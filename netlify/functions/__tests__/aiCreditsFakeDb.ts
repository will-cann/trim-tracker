/**
 * In-memory stand-in for billing_accounts / ai_credit_grants / ai_credit_ledger
 * that understands the statements aiCreditsStore.ts issues. Shared by the
 * aiCredits*.test.ts files; not a test itself.
 *
 *   vi.mock('../utils/db', () => fakeDb.dbModule());
 */
import { vi } from 'vitest';

export interface FakeAccount {
    company_id: string;
    billing_mode: string;
    subscription_status: string;
    included_monthly_microcredits: number;
    cached_microcredit_balance: number;
    trial_ends_at: string | null;
    current_period_start: string | null;
    current_period_end: string | null;
}
export interface FakeGrant {
    id: string;
    company_id: string;
    source_type: string;
    idempotency_key: string | null;
    invoice_id: string | null;
    initial_microcredits: number;
    remaining_microcredits: number;
    expires_at: string | null;
    created_at: string;
}
export interface FakeLedger {
    id: string;
    company_id: string;
    user_id: string | null;
    request_id: string;
    entry_type: string;
    workflow: string | null;
    model: string | null;
    input_tokens: number | null;
    output_tokens: number | null;
    cache_read_tokens: number | null;
    cache_write_tokens: number | null;
    delta_microcredits: number;
    balance_after_microcredits: number;
    metadata: Record<string, unknown>;
    shadow: boolean;
    settled: boolean;
    created_at: string;
}

const norm = (s: string) => s.replace(/\s+/g, ' ').trim();

export class FakeDb {
    accounts = new Map<string, FakeAccount>();
    grants: FakeGrant[] = [];
    ledger: FakeLedger[] = [];
    /** Every statement executed, normalised, in order (transaction control included). */
    statements: string[] = [];
    /** Throw this from every query (e.g. a 42P01 error) — set to null to behave normally. */
    failWith: Error | null = null;
    /** When set, `pool.connect()` rejects with it. */
    connectError: Error | null = null;
    now = () => new Date();
    private seq = 0;
    released = 0;

    newId(prefix = 'id'): string {
        this.seq += 1;
        return `${prefix}-${String(this.seq).padStart(4, '0')}`;
    }

    account(companyId: string, patch: Partial<FakeAccount> = {}): FakeAccount {
        const row: FakeAccount = {
            company_id: companyId,
            billing_mode: 'self_serve',
            subscription_status: 'active',
            included_monthly_microcredits: 1_000_000,
            cached_microcredit_balance: 0,
            trial_ends_at: null,
            current_period_start: null,
            current_period_end: null,
            ...patch,
        };
        this.accounts.set(companyId, row);
        return row;
    }

    grant(companyId: string, sourceType: string, microcredits: number, opts: { expiresAt?: string | null; createdAt?: string; key?: string } = {}): FakeGrant {
        const row: FakeGrant = {
            id: this.newId('grant'),
            company_id: companyId,
            source_type: sourceType,
            idempotency_key: opts.key ?? `${sourceType}:${this.seq}`,
            invoice_id: null,
            initial_microcredits: microcredits,
            remaining_microcredits: microcredits,
            expires_at: opts.expiresAt ?? null,
            created_at: opts.createdAt ?? this.now().toISOString(),
        };
        this.grants.push(row);
        return row;
    }

    liveGrants(companyId: string, asOf: Date): FakeGrant[] {
        return this.grants
            .filter(g => g.company_id === companyId && g.remaining_microcredits > 0 && (g.expires_at === null || new Date(g.expires_at) > asOf))
            .sort((a, b) => {
                if (a.expires_at === null && b.expires_at !== null) return 1;
                if (a.expires_at !== null && b.expires_at === null) return -1;
                if (a.expires_at !== null && b.expires_at !== null && a.expires_at !== b.expires_at) return a.expires_at < b.expires_at ? -1 : 1;
                return a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : 0;
            });
    }

    openReserved(companyId: string, exclude?: string): number {
        return this.ledger
            .filter(l => l.company_id === companyId && l.entry_type === 'reserve' && !l.settled && !l.shadow && l.request_id !== exclude)
            .reduce((s, l) => s + -l.delta_microcredits, 0);
    }

    query = async (text: string, values: unknown[] = []): Promise<{ rows: any[]; rowCount: number }> => {
        const q = norm(text);
        this.statements.push(q);
        if (this.failWith) throw this.failWith;
        const rows = this.run(q, values);
        return { rows, rowCount: rows.length };
    };

    private run(q: string, v: unknown[]): any[] {
        if (q === 'BEGIN' || q === 'COMMIT' || q === 'ROLLBACK') return [];

        if (q.startsWith('SELECT') && q.includes('FROM billing_accounts WHERE company_id = $1')) {
            const a = this.accounts.get(String(v[0]));
            return a ? [{ ...a }] : [];
        }
        if (q.startsWith('UPDATE billing_accounts SET cached_microcredit_balance = $2')) {
            const a = this.accounts.get(String(v[0]));
            if (a) a.cached_microcredit_balance = Number(v[1]);
            return [];
        }
        if (q.startsWith('UPDATE billing_accounts b SET cached_microcredit_balance = live.total')) {
            const asOf = new Date(String(v[0]));
            const changed: any[] = [];
            for (const a of this.accounts.values()) {
                const total = this.liveGrants(a.company_id, asOf).reduce((s, g) => s + g.remaining_microcredits, 0);
                if (a.cached_microcredit_balance !== total) { a.cached_microcredit_balance = total; changed.push({ company_id: a.company_id }); }
            }
            return changed;
        }

        if (q.includes('FROM ai_credit_grants WHERE company_id = $1 AND remaining_microcredits > 0')) {
            const live = this.liveGrants(String(v[0]), new Date(String(v[1])));
            if (q.startsWith('SELECT COALESCE(SUM(remaining_microcredits)')) return [{ total: live.reduce((s, g) => s + g.remaining_microcredits, 0) }];
            return live.map(g => ({ ...g }));
        }
        if (q.startsWith('UPDATE ai_credit_grants SET remaining_microcredits = remaining_microcredits - $2 WHERE id = $1')) {
            const g = this.grants.find(x => x.id === v[0]);
            if (!g) return [];
            g.remaining_microcredits -= Number(v[1]);
            if (g.remaining_microcredits < 0) throw Object.assign(new Error('check constraint remaining_microcredits >= 0'), { code: '23514' });
            return [{ remaining_microcredits: g.remaining_microcredits }];
        }
        if (q.startsWith('INSERT INTO ai_credit_grants')) {
            const [companyId, sourceType, key, invoiceId, micro, expiresAt] = v as [string, string, string, string | null, number, string | null];
            if (this.grants.some(g => g.idempotency_key === key)) return [];
            const row: FakeGrant = {
                id: this.newId('grant'), company_id: companyId, source_type: sourceType, idempotency_key: key, invoice_id: invoiceId,
                initial_microcredits: micro, remaining_microcredits: micro, expires_at: expiresAt, created_at: this.now().toISOString(),
            };
            this.grants.push(row);
            return [{ ...row }];
        }
        if (q.startsWith('UPDATE ai_credit_grants g SET remaining_microcredits = 0')) {
            const asOf = new Date(String(v[0]));
            const out: any[] = [];
            for (const g of this.grants) {
                if (g.remaining_microcredits > 0 && g.expires_at !== null && new Date(g.expires_at) <= asOf) {
                    out.push({ id: g.id, company_id: g.company_id, source_type: g.source_type, expired_microcredits: g.remaining_microcredits });
                    g.remaining_microcredits = 0;
                }
            }
            return out;
        }

        if (q.startsWith('SELECT COALESCE(SUM(-delta_microcredits), 0) AS total FROM ai_credit_ledger')) {
            const exclude = q.includes('request_id <> $2') ? String(v[1]) : undefined;
            return [{ total: this.openReserved(String(v[0]), exclude) }];
        }
        if (q.startsWith('INSERT INTO ai_credit_ledger')) {
            const [companyId, userId, requestId, entryType, workflow, model, inT, outT, crT, cwT, delta, balanceAfter, metadata, shadow, settled] = v as any[];
            if (this.ledger.some(l => l.request_id === requestId && l.entry_type === entryType)) return [];
            const row: FakeLedger = {
                id: this.newId('ledger'), company_id: companyId, user_id: userId, request_id: requestId, entry_type: entryType, workflow,
                model, input_tokens: inT, output_tokens: outT, cache_read_tokens: crT, cache_write_tokens: cwT,
                delta_microcredits: Number(delta), balance_after_microcredits: Number(balanceAfter),
                metadata: JSON.parse(String(metadata)), shadow: Boolean(shadow), settled: Boolean(settled), created_at: this.now().toISOString(),
            };
            this.ledger.push(row);
            return [{ ...row }];
        }
        if (q.startsWith("SELECT * FROM ai_credit_ledger WHERE request_id = $1 AND entry_type = 'reserve' AND settled = false")) {
            const l = this.ledger.find(x => x.request_id === v[0] && x.entry_type === 'reserve' && !x.settled);
            return l ? [{ ...l }] : [];
        }
        if (q.startsWith("UPDATE ai_credit_ledger SET settled = true WHERE request_id = $1")) {
            const l = this.ledger.find(x => x.request_id === v[0] && x.entry_type === 'reserve' && !x.settled);
            if (!l) return [];
            l.settled = true;
            return [{ id: l.id }];
        }
        if (q.startsWith("SELECT * FROM ai_credit_ledger WHERE entry_type = 'reserve' AND settled = false AND created_at < NOW()")) {
            const minutes = Number(v[0]);
            const cutoff = this.now().getTime() - minutes * 60_000;
            return this.ledger.filter(l => l.entry_type === 'reserve' && !l.settled && new Date(l.created_at).getTime() < cutoff).map(l => ({ ...l }));
        }
        if (q.includes("entry_type = 'settle'") && q.includes('GROUP BY')) {
            const settles = this.ledger.filter(l => l.company_id === v[0] && l.entry_type === 'settle' && l.created_at >= String(v[1]) && l.created_at < String(v[2]));
            const charged = (l: FakeLedger) => Number(l.metadata.chargedMicrocredits ?? 0);
            if (q.startsWith('SELECT workflow')) {
                const m = new Map<string, { microcredits: number; calls: number }>();
                for (const l of settles) { const e = m.get(l.workflow ?? '') ?? { microcredits: 0, calls: 0 }; e.microcredits += charged(l); e.calls += 1; m.set(l.workflow ?? '', e); }
                return Array.from(m, ([workflow, e]) => ({ workflow, ...e }));
            }
            if (q.startsWith('SELECT l.user_id')) {
                const m = new Map<string, { microcredits: number; calls: number }>();
                for (const l of settles) { const k = l.user_id ?? ''; const e = m.get(k) ?? { microcredits: 0, calls: 0 }; e.microcredits += charged(l); e.calls += 1; m.set(k, e); }
                return Array.from(m, ([user_id, e]) => ({ user_id: user_id || null, user_name: user_id ? `User ${user_id}` : null, ...e }));
            }
            const m = new Map<string, number>();
            for (const l of settles) { const d = l.created_at.slice(0, 10); m.set(d, (m.get(d) ?? 0) + charged(l)); }
            return Array.from(m, ([date, microcredits]) => ({ date, microcredits }));
        }
        if (q.startsWith('SELECT l.*, u.name AS user_name FROM ai_credit_ledger l')) {
            return this.ledger
                .filter(l => l.company_id === v[0] && l.created_at >= String(v[1]) && l.created_at < String(v[2]))
                .sort((a, b) => (a.created_at < b.created_at ? 1 : -1))
                .slice(0, Number(v[3]))
                .map(l => ({ ...l, user_name: l.user_id ? `User ${l.user_id}` : null }));
        }
        throw new Error(`FakeDb: unhandled statement: ${q.slice(0, 120)}`);
    }

    /** `sql` tagged template: interpolations become $n placeholders in order. */
    sql = (strings: TemplateStringsArray, ...values: unknown[]) => {
        let text = '';
        strings.forEach((s, i) => { text += s; if (i < values.length) text += `$${i + 1}`; });
        return this.query(text, values);
    };

    connect = vi.fn(async () => {
        if (this.connectError) throw this.connectError;
        return { query: this.query, release: () => { this.released += 1; } };
    });

    dbModule() {
        return { sql: this.sql, pool: { connect: this.connect, query: this.query } };
    }

    /** Statements between the last BEGIN and its COMMIT/ROLLBACK. */
    lastTransaction(): string[] {
        const end = this.statements.length;
        let start = this.statements.lastIndexOf('BEGIN');
        if (start === -1) start = 0;
        return this.statements.slice(start, end);
    }
}

export const missingTable = () => Object.assign(new Error('relation "ai_credit_ledger" does not exist'), { code: '42P01' });
