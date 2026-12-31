import React, { useState, useEffect, useRef } from 'react';
import {
  ArrowRight, BookOpen, Check, CheckCircle2, ChevronRight, ClipboardList, Eye, LayoutGrid,
  Lock, MessageSquare, Mic, Repeat, ShieldCheck, Smartphone, Users, Scale, Scissors, FlaskConical,
  Package, ShoppingCart, BarChart3, Sparkles,
} from 'lucide-react';
import { ActionPreview } from './ActionPreview';
import type { ProposedAction } from '../types/definitions';
import logo from '../assets/logo.png';
import { NeurocannLogo } from './public/NeurocannLogo';
import { Reveal } from './public/Reveal';
import { Eyebrow } from './public/Eyebrow';
import { PublicNav } from './public/PublicNav';
import { PublicFooter } from './public/PublicFooter';
import { Link } from './public/Link';
import { useStartTrial } from './public/useStartTrial';
import { BlogCard } from './Blog/BlogCard';
import { getLatestPosts } from '../lib/blog';
import { BLOG_BASE_PATH, PRICING_PATH, demoPath } from '../lib/publicRouter';
import { FRONTLINE_FAQ, type FaqItem } from './public/publicFaq';
import {
  INCLUDED_MONTHLY_MICROCREDITS, METRC_SEAT, PLANS, TRIAL_DAYS, TRIAL_MICROCREDITS, formatCredits,
} from '../../shared/billing/plans';

const usd = (cents: number) => `$${Math.round(cents / 100)}`;

/* ─── Demo conversation data ─── */
type DemoStep =
  | { type: 'user'; text: string }
  | { type: 'ai'; text: string }
  | { type: 'actions'; actions: ProposedAction[] }
  | { type: 'confirmed' }
  | { type: 'pause'; ms: number };

const DEMO_SCENARIOS: DemoStep[][] = [
  // 1. Assign work from a sentence
  [
    { type: 'user', text: "Have Dana scout Flower 2 for PM before Friday's defoliation. High priority." },
    { type: 'ai', text: "Creating the task on Dana's list, due Thursday." },
    {
      type: 'actions',
      actions: [
        { type: 'create_human_task', data: { title: 'IPM scout — Flower 2 (PM check)', priority: 'high', category: 'ipm', assignee: 'Dana R.', dueDate: 'Thu' } },
      ],
    },
    { type: 'pause', ms: 2000 },
    { type: 'confirmed' },
    { type: 'pause', ms: 2400 },
  ],
  // 2. Cultivation move with placement
  [
    { type: 'user', text: 'Move the OG Kush from Veg 2 to Flower 1, benches 1 and 2' },
    { type: 'ai', text: "Moving all 24 plants, flipping them to flower and placing them on benches 1–2." },
    {
      type: 'actions',
      actions: [
        { type: 'move_plants', data: { strain: 'OG Kush', sourceRoomName: 'Veg Room 2', targetRoomName: 'Flower Room 1', plantCount: 24 } },
      ],
    },
    { type: 'pause', ms: 2000 },
    { type: 'confirmed' },
    { type: 'pause', ms: 2400 },
  ],
  // 3. Ask, then act
  [
    { type: 'user', text: "What's overdue in Flower 1?" },
    { type: 'ai', text: 'Two tasks: trellis layer 2 (Marco, due yesterday) and the week-5 flush check. Want me to reassign the trellis?' },
    { type: 'user', text: 'Give trellis to Sam, due tomorrow' },
    { type: 'ai', text: 'Updating the task.' },
    {
      type: 'actions',
      actions: [
        { type: 'update_human_task', data: { taskTitle: 'Trellis layer 2 — Flower 1', assignee: 'Sam K.', status: 'pending', dueDate: 'Tomorrow' } },
      ],
    },
    { type: 'pause', ms: 2000 },
    { type: 'confirmed' },
    { type: 'pause', ms: 2400 },
  ],
  // 4. Harvest day by voice
  [
    { type: 'user', text: 'Plant 7 is 512 grams, has some PM' },
    { type: 'ai', text: 'Logging the weight and flagging the plant.' },
    {
      type: 'actions',
      actions: [
        { type: 'record_plant_weight', data: { plantNumber: 7, weight: 512, harvestName: 'Wedding Cake #2' } },
        { type: 'flag_contamination', data: { plantNumber: 7, contaminationType: 'powdery_mildew', severity: 'minor' } },
      ],
    },
    { type: 'pause', ms: 2000 },
    { type: 'confirmed' },
    { type: 'pause', ms: 2400 },
  ],
  // 5. An SOP starts a real run
  [
    { type: 'user', text: 'Start the Hash to Rosin SOP with 2 kg of Wedding Cake bubble hash' },
    { type: 'ai', text: 'Starting the run from the template, pulling from your bubble hash inventory.' },
    {
      type: 'actions',
      actions: [
        {
          type: 'start_extraction_run',
          data: {
            strain: 'Wedding Cake',
            templateName: 'Hash to Rosin',
            inputs: [{ packageType: 'bubble_hash', quantity: 2000, unit: 'g' }],
            targetProduct: 'live_rosin',
          },
        },
      ],
    },
    { type: 'pause', ms: 2000 },
    { type: 'confirmed' },
    { type: 'pause', ms: 2400 },
  ],
];

const AIChatDemo: React.FC = () => {
  const [scenarioIndex, setScenarioIndex] = useState(0);
  const [stepIndex, setStepIndex] = useState(0);
  const [typingText, setTypingText] = useState('');
  const [isTyping, setIsTyping] = useState(false);
  const [messages, setMessages] = useState<Array<{ role: 'user' | 'ai'; text: string }>>([]);
  const [pendingActions, setPendingActions] = useState<ProposedAction[] | null>(null);
  const [actionStatus, setActionStatus] = useState<'confirmed' | undefined>(undefined);
  const containerRef = useRef<HTMLDivElement>(null);

  const scenario = DEMO_SCENARIOS[scenarioIndex];

  useEffect(() => {
    if (stepIndex >= scenario.length) {
      const timeout = setTimeout(() => {
        setScenarioIndex((s) => (s + 1) % DEMO_SCENARIOS.length);
        setStepIndex(0);
        setMessages([]);
        setPendingActions(null);
        setActionStatus(undefined);
        setTypingText('');
      }, 500);
      return () => clearTimeout(timeout);
    }

    const step = scenario[stepIndex];

    if (step.type === 'user' || step.type === 'ai') {
      setIsTyping(true);
      let charIndex = 0;
      const speed = step.type === 'user' ? 28 : 16;

      const typeInterval = setInterval(() => {
        if (charIndex <= step.text.length) {
          setTypingText(step.text.slice(0, charIndex));
          charIndex++;
        } else {
          clearInterval(typeInterval);
          setIsTyping(false);
          setMessages((prev) => [...prev, { role: step.type as 'user' | 'ai', text: step.text }]);
          setTypingText('');
          setTimeout(() => setStepIndex((s) => s + 1), 400);
        }
      }, speed);

      return () => clearInterval(typeInterval);
    }

    if (step.type === 'actions') {
      const timeout = setTimeout(() => {
        setPendingActions(step.actions);
        setActionStatus(undefined);
        setStepIndex((s) => s + 1);
      }, 300);
      return () => clearTimeout(timeout);
    }

    if (step.type === 'confirmed') {
      setActionStatus('confirmed');
      setTimeout(() => setStepIndex((s) => s + 1), 100);
      return;
    }

    if (step.type === 'pause') {
      const timeout = setTimeout(() => setStepIndex((s) => s + 1), step.ms);
      return () => clearTimeout(timeout);
    }
  }, [stepIndex, scenarioIndex, scenario]);

  useEffect(() => {
    if (containerRef.current) {
      containerRef.current.scrollTop = containerRef.current.scrollHeight;
    }
  }, [messages, typingText, pendingActions, actionStatus]);

  const currentStep = stepIndex < scenario.length ? scenario[stepIndex] : null;
  const typingRole = currentStep && (currentStep.type === 'user' || currentStep.type === 'ai') ? currentStep.type : null;

  return (
    <div className="w-full max-w-lg">
      <div className="bg-white border border-gray-200 rounded-2xl overflow-hidden" style={{ boxShadow: '0 1px 3px rgba(0,0,0,0.04), 0 8px 24px rgba(0,0,0,0.06)' }}>
        <div className="flex items-center gap-2 px-5 py-3.5 border-b border-gray-100">
          <div className="w-7 h-7 rounded-lg bg-emerald-500 flex items-center justify-center overflow-hidden">
            <img src={logo} alt="" className="w-4 h-4 object-contain brightness-0 invert" />
          </div>
          <span className="text-sm font-bold text-gray-900 tracking-tight">neurocann</span>
          <div className="ml-auto flex items-center gap-1.5">
            <div className="w-2 h-2 rounded-full bg-emerald-400"></div>
            <span className="text-xs text-gray-400">Online</span>
          </div>
        </div>

        <div ref={containerRef} className="px-5 py-5 space-y-3 min-h-[320px] max-h-[380px] overflow-y-auto scrollbar-hide">
          {messages.map((msg, i) => (
            <div key={i} className={`flex ${msg.role === 'user' ? 'justify-end' : 'justify-start'}`}>
              <div
                className={`max-w-[85%] px-4 py-2.5 text-sm leading-relaxed rounded-2xl ${
                  msg.role === 'user'
                    ? 'bg-gray-900 text-white rounded-br-md'
                    : 'bg-gray-50 text-gray-800 rounded-bl-md'
                }`}
              >
                {msg.text}
              </div>
            </div>
          ))}

          {typingRole && typingText && (
            <div className={`flex ${typingRole === 'user' ? 'justify-end' : 'justify-start'}`}>
              <div
                className={`max-w-[85%] px-4 py-2.5 text-sm leading-relaxed rounded-2xl ${
                  typingRole === 'user'
                    ? 'bg-gray-900 text-white rounded-br-md'
                    : 'bg-gray-50 text-gray-800 rounded-bl-md'
                }`}
              >
                {typingText}
                {isTyping && <span className="inline-block w-0.5 h-4 bg-current ml-0.5 align-middle animate-pulse"></span>}
              </div>
            </div>
          )}

          {typingRole && !typingText && (
            <div className={`flex ${typingRole === 'user' ? 'justify-end' : 'justify-start'}`}>
              <div className={`px-4 py-3 rounded-2xl flex gap-1 ${
                typingRole === 'user' ? 'bg-gray-900 rounded-br-md' : 'bg-gray-50 rounded-bl-md'
              }`}>
                <span className={`w-1.5 h-1.5 rounded-full animate-bounce ${typingRole === 'user' ? 'bg-gray-500' : 'bg-gray-300'}`} style={{ animationDelay: '0ms' }}></span>
                <span className={`w-1.5 h-1.5 rounded-full animate-bounce ${typingRole === 'user' ? 'bg-gray-500' : 'bg-gray-300'}`} style={{ animationDelay: '150ms' }}></span>
                <span className={`w-1.5 h-1.5 rounded-full animate-bounce ${typingRole === 'user' ? 'bg-gray-500' : 'bg-gray-300'}`} style={{ animationDelay: '300ms' }}></span>
              </div>
            </div>
          )}

          {pendingActions && (
            <div className="pt-1">
              <ActionPreview
                actions={pendingActions}
                readonly={actionStatus === 'confirmed'}
                status={actionStatus}
                {...(!actionStatus && {
                  onConfirm: () => {},
                  onCancel: () => {},
                })}
              />
            </div>
          )}
        </div>

        <div className="px-4 pb-4">
          <div className="flex items-center gap-3 bg-gray-50 rounded-xl px-4 py-3">
            <Mic className="w-4 h-4 text-emerald-500 shrink-0" strokeWidth={2} aria-hidden="true" />
            <span className="text-sm text-gray-300 select-none">Talk or type — assign, move, log, ask…</span>
          </div>
        </div>
      </div>
    </div>
  );
};

/* ─── Static UI mockups ─── */

const MockRoomCard: React.FC<{
  name: string; phase: string; strain: string; plants: number;
  health: number; day?: string; phaseColor: string;
}> = ({ name, phase, strain, plants, health, day, phaseColor }) => (
  <div className={`border rounded-xl p-4 bg-white ${health >= 90 ? 'border-gray-200' : health >= 70 ? 'border-amber-300' : 'border-red-300'}`}>
    <div className="flex items-center justify-between mb-3">
      <span className="text-sm font-bold text-gray-900">{name}</span>
      <span className={`text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full ${phaseColor}`}>{phase}</span>
    </div>
    <div className="text-xs text-gray-400 mb-3">
      <div className="truncate">{strain}</div>
      <div className="flex items-center gap-2 whitespace-nowrap">
        <span>{plants} plants</span>
        {day && <>
          <span className="text-gray-200">|</span>
          <span>{day}</span>
        </>}
      </div>
    </div>
    <div className="flex items-center gap-2">
      <div className="flex-1 h-1.5 bg-gray-100 rounded-full overflow-hidden">
        <div
          className={`h-full rounded-full transition-all ${health >= 90 ? 'bg-emerald-400' : health >= 70 ? 'bg-amber-400' : 'bg-red-400'}`}
          style={{ width: `${health}%` }}
        />
      </div>
      <span className={`text-[11px] font-bold tabular-nums ${health >= 90 ? 'text-emerald-500' : health >= 70 ? 'text-amber-500' : 'text-red-500'}`}>
        {health}%
      </span>
    </div>
  </div>
);

/** Flower Room 2 as the map view sees it: 4 benches × 8 positions, a wet corner lighting up. */
const MockRoomGrid: React.FC = () => {
  const risk: Record<string, number> = {
    '2-5': 0.35, '2-6': 0.55, '2-7': 0.8, '3-5': 0.45, '3-6': 0.9, '3-7': 1, '3-8': 0.6, '1-7': 0.2,
  };
  const benches = [1, 2, 3, 4];
  const positions = [1, 2, 3, 4, 5, 6, 7, 8];
  return (
    <div>
      <div className="flex items-center justify-between mb-4">
        <div>
          <div className="text-sm font-black text-gray-900">Flower Room 2 — map</div>
          <div className="text-[11px] text-gray-400">OG Kush · day 38 of 63 · 4 benches × 8</div>
        </div>
        <span className="text-[10px] font-bold uppercase tracking-wider px-2.5 py-1 rounded-full bg-amber-50 text-amber-600">3 active events</span>
      </div>
      <div className="space-y-1.5 max-w-xl">
        {benches.map((b) => (
          <div key={b} className="flex items-center gap-2">
            <span className="w-7 text-[10px] font-bold text-gray-300 tabular-nums">B{b}</span>
            <div className="flex-1 grid grid-cols-8 gap-1.5">
              {positions.map((p) => {
                const r = risk[`${b}-${p}`] ?? 0;
                const bg = r === 0 ? 'rgba(59,181,112,0.14)' : `rgba(223,91,89,${0.15 + r * 0.65})`;
                return (
                  <div
                    key={p}
                    className="h-8 sm:h-9 rounded-md border flex items-center justify-center"
                    style={{ background: bg, borderColor: r >= 0.8 ? 'rgba(223,91,89,0.6)' : 'rgba(0,0,0,0.05)' }}
                    aria-hidden="true"
                  >
                    {r >= 0.8 && <span className="w-1.5 h-1.5 rounded-full bg-white/90" />}
                  </div>
                );
              })}
            </div>
          </div>
        ))}
      </div>
      <div className="mt-4 grid sm:grid-cols-3 gap-2">
        {[
          { label: 'Cull', detail: 'B3-7', tone: 'text-red-600 bg-red-50' },
          { label: 'Isolate', detail: 'B3-6, B3-8 → Flower 3', tone: 'text-amber-600 bg-amber-50' },
          { label: 'Leave empty at flip', detail: 'B3-5 … B3-8', tone: 'text-gray-600 bg-gray-100' },
        ].map((m) => (
          <div key={m.label} className="rounded-lg bg-gray-50 px-3 py-2">
            <span className={`text-[9px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded ${m.tone}`}>{m.label}</span>
            <div className="text-[11px] font-bold text-gray-700 mt-1 tabular-nums">{m.detail}</div>
          </div>
        ))}
      </div>
      <p className="mt-3 text-[11px] text-gray-400">Same corner flagged last cycle. History survives the harvest.</p>
    </div>
  );
};

/** A cultivation SOP as the builder shows it: tracks down the side, weeks across, phases on top. */
const MockSOPCalendar: React.FC = () => {
  const weeks = 10;
  const tracks: { name: string; color: string; events: { label: string; start: number; span: number; critical?: boolean }[] }[] = [
    { name: 'Feeding', color: 'bg-emerald-500', events: [
      { label: 'Veg A', start: 1, span: 3 }, { label: 'Bloom 1', start: 4, span: 3 }, { label: 'Bloom 2', start: 7, span: 2 }, { label: 'Flush', start: 9, span: 2, critical: true },
    ] },
    { name: 'IPM', color: 'bg-blue-500', events: [
      { label: 'Scout + foliar · weekly', start: 1, span: 6 }, { label: 'Scout only', start: 7, span: 4 },
    ] },
    { name: 'Training', color: 'bg-amber-500', events: [
      { label: 'Top', start: 2, span: 1 }, { label: 'Trellis 1', start: 4, span: 1 }, { label: 'Defoliate', start: 6, span: 1, critical: true }, { label: 'Trellis 2', start: 7, span: 1 },
    ] },
    { name: 'Environment', color: 'bg-violet-500', events: [
      { label: '78°F · 65% RH', start: 1, span: 3 }, { label: '76°F · 55%', start: 4, span: 4 }, { label: '72°F · 45%', start: 8, span: 3 },
    ] },
  ];
  return (
    <div>
      <div className="flex items-center justify-between mb-4">
        <div>
          <div className="text-sm font-black text-gray-900">OG Kush — standard cycle</div>
          <div className="text-[11px] text-gray-400">Cultivation SOP · 3 wk veg · 7 wk flower · 4 tracks</div>
        </div>
        <span className="text-[10px] font-bold uppercase tracking-wider px-2.5 py-1 rounded-full bg-violet-50 text-violet-600">Template</span>
      </div>
      <div className="overflow-hidden">
        <div className="grid items-center gap-y-1.5" style={{ gridTemplateColumns: `5.5rem repeat(${weeks}, minmax(0, 1fr))`, columnGap: '3px' }}>
          <div />
          <div className="rounded-md bg-blue-50 text-blue-600 text-[9px] font-bold uppercase tracking-wider text-center py-1" style={{ gridColumn: '2 / span 3' }}>Veg</div>
          <div className="rounded-md bg-emerald-50 text-emerald-600 text-[9px] font-bold uppercase tracking-wider text-center py-1" style={{ gridColumn: '5 / span 7' }}>Flower</div>
          <div />
          {Array.from({ length: weeks }, (_, i) => (
            <div key={i} className="text-center text-[9px] font-bold text-gray-300 tabular-nums">W{i + 1}</div>
          ))}
          {tracks.map((t) => (
            <React.Fragment key={t.name}>
              <div className="flex items-center gap-1.5 pr-2">
                <span className={`w-1.5 h-1.5 rounded-full ${t.color}`} />
                <span className="text-[11px] font-bold text-gray-700 truncate">{t.name}</span>
              </div>
              <div className="relative h-7" style={{ gridColumn: `2 / span ${weeks}` }}>
                <div className="absolute inset-0 grid" style={{ gridTemplateColumns: `repeat(${weeks}, minmax(0, 1fr))`, gridTemplateRows: '1fr', columnGap: '3px' }}>
                  {Array.from({ length: weeks }, (_, i) => (
                    <div key={i} className="rounded-md bg-gray-50" style={{ gridColumn: `${i + 1} / span 1`, gridRow: 1 }} />
                  ))}
                  {t.events.map((e) => (
                    <div
                      key={e.label + e.start}
                      className={`relative h-7 rounded-md px-2 flex items-center text-[10px] font-bold text-white truncate ${t.color} ${e.critical ? 'ring-2 ring-red-300 ring-offset-1' : ''}`}
                      style={{ gridColumn: `${e.start} / span ${e.span}`, gridRow: 1 }}
                      title={e.label}
                    >
                      <span className="truncate">{e.label}</span>
                    </div>
                  ))}
                </div>
              </div>
            </React.Fragment>
          ))}
        </div>
      </div>
      <div className="mt-4 flex flex-wrap gap-x-4 gap-y-1.5 text-[11px] text-gray-400">
        <span className="inline-flex items-center gap-1.5"><Repeat className="w-3 h-3" aria-hidden="true" /> Recurrence</span>
        <span className="inline-flex items-center gap-1.5"><span className="w-3 h-3 rounded-sm ring-2 ring-red-300 ring-offset-1" aria-hidden="true" /> Critical step</span>
        <span className="inline-flex items-center gap-1.5"><Package className="w-3 h-3" aria-hidden="true" /> Supplies on events</span>
        <span className="inline-flex items-center gap-1.5"><Sparkles className="w-3 h-3" aria-hidden="true" /> Presets to start from</span>
      </div>
    </div>
  );
};

const Avatar: React.FC<{ initials: string; tone: string }> = ({ initials, tone }) => (
  <span className={`w-6 h-6 rounded-full text-[9px] font-black flex items-center justify-center shrink-0 ${tone}`} aria-hidden="true">{initials}</span>
);

/** The task list a cultivation lead opens at 7am. */
const MockTaskBoard: React.FC = () => {
  const tasks = [
    { title: 'IPM scout — Flower 2 (PM check)', who: 'DR', tone: 'bg-emerald-100 text-emerald-700', due: 'Today', priority: 'High', pTone: 'bg-red-50 text-red-600', origin: 'voice', hybrid: 'Log health events' },
    { title: 'Trellis layer 2 — Flower 1', who: 'SK', tone: 'bg-blue-100 text-blue-700', due: 'Tomorrow', priority: 'Medium', pTone: 'bg-amber-50 text-amber-600', origin: 'chat' },
    { title: 'Defoliation — Flower 2, benches 3–4', who: 'B', tone: 'bg-violet-100 text-violet-700', due: 'Fri', priority: 'Medium', pTone: 'bg-amber-50 text-amber-600', origin: 'chat' },
    { title: 'Reorder rockwool — par level hit', who: 'MA', tone: 'bg-amber-100 text-amber-700', due: 'Mon', priority: 'Low', pTone: 'bg-gray-100 text-gray-500', origin: 'supplies', hybrid: 'Draft PO' },
    { title: 'Week-5 flush check — Flower 1', who: 'DR', tone: 'bg-emerald-100 text-emerald-700', due: 'Done 9:12 AM · Dana R.', priority: 'Done', pTone: 'bg-emerald-50 text-emerald-600', origin: 'voice', done: true },
  ];
  const originIcon = (o: string) => {
    if (o === 'voice') return <Mic className="w-3 h-3" aria-hidden="true" />;
    if (o === 'chat') return <MessageSquare className="w-3 h-3" aria-hidden="true" />;
    return <Package className="w-3 h-3" aria-hidden="true" />;
  };
  return (
    <div>
      <div className="flex items-center justify-between mb-4 gap-3">
        <div className="flex items-center gap-1 text-[11px] font-bold shrink-0">
          {['Cards', 'Table', 'Calendar'].map((v, i) => (
            <span key={v} className={`px-2.5 py-1 rounded-md ${i === 1 ? 'bg-gray-900 text-white' : 'text-gray-400'}`}>{v}</span>
          ))}
        </div>
        <span className="hidden sm:block text-[10px] font-bold text-gray-400 text-right">Saved view · <span className="text-gray-700">Cultivation — this week</span></span>
      </div>
      <div className="grid grid-cols-3 gap-2 mb-4">
        {[
          { label: 'Due today', value: '6', color: 'text-gray-900' },
          { label: 'Overdue', value: '1', color: 'text-red-500' },
          { label: 'Done this week', value: '38', color: 'text-emerald-600' },
        ].map((s) => (
          <div key={s.label} className="bg-gray-50 rounded-lg px-3 py-2">
            <div className={`text-base font-black tabular-nums ${s.color}`}>{s.value}</div>
            <div className="text-[10px] text-gray-400 font-medium">{s.label}</div>
          </div>
        ))}
      </div>
      <div className="space-y-1.5">
        {tasks.map((t) => (
          <div key={t.title} className={`flex items-center gap-3 px-3 py-2.5 rounded-lg border ${t.done ? 'border-gray-100 bg-gray-50/60' : 'border-gray-100 bg-white'}`}>
            <span className={`w-4 h-4 rounded-full border-2 flex items-center justify-center shrink-0 ${t.done ? 'border-emerald-500 bg-emerald-500' : 'border-gray-300'}`} aria-hidden="true">
              {t.done && <Check className="w-2.5 h-2.5 text-white" strokeWidth={4} />}
            </span>
            <div className="flex-1 min-w-0">
              <div className={`text-xs font-bold truncate ${t.done ? 'text-gray-400 line-through' : 'text-gray-800'}`}>{t.title}</div>
              <div className="flex items-center gap-2 mt-0.5 text-[10px] text-gray-400">
                <span className="inline-flex items-center gap-1">{originIcon(t.origin)}</span>
                <span className="tabular-nums">{t.due}</span>
                {t.hybrid && (
                  <span className="inline-flex items-center gap-1 text-violet-600 font-bold">
                    <ChevronRight className="w-3 h-3" aria-hidden="true" /> on complete: {t.hybrid}
                  </span>
                )}
              </div>
            </div>
            <span className={`hidden sm:inline text-[9px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded ${t.pTone}`}>{t.priority}</span>
            <Avatar initials={t.who} tone={t.tone} />
          </div>
        ))}
      </div>
    </div>
  );
};

/** The answer the AI gives when a room underperforms, then the action it proposes and the person confirms. */
const HOTSPOT_ANSWER_ACTIONS: ProposedAction[] = [
  { type: 'move_plants', data: { strain: 'OG Kush', sourceRoomName: 'Flower 2', targetRoomName: 'Flower 3', plantCount: 2 } },
  { type: 'create_human_task', data: { title: 'Pull B3-6 and B3-8 to Flower 3', priority: 'high', category: 'cultivation', assignee: 'Dana R.', dueDate: 'Today' } },
];

const Bubble: React.FC<{ role: 'user' | 'ai'; children: React.ReactNode }> = ({ role, children }) => (
  <div className={`flex ${role === 'user' ? 'justify-end' : 'justify-start'}`}>
    <div
      className={`text-sm leading-relaxed px-4 py-2.5 rounded-2xl ${
        role === 'user' ? 'max-w-[85%] bg-gray-900 text-white rounded-br-md' : 'max-w-[92%] bg-gray-50 text-gray-800 rounded-bl-md py-3'
      }`}
    >
      {children}
    </div>
  </div>
);

const MockAskAnything: React.FC = () => (
  <div>
    <div className="space-y-3">
      <Bubble role="user">Why is Flower 2 underperforming?</Bubble>
      <Bubble role="ai">
        Flower 2 has had 3 bud rot events on the same bench since the flip: B3, positions 6 to 8, the corner that flagged last cycle too.
        Move B3-6 and B3-8 to Flower 3 today, and leave B3-5 through B3-8 empty at the next flip.
        <div className="mt-2 text-[10px] font-bold uppercase tracking-wider text-gray-400">read from hot spots · health log · no changes made</div>
      </Bubble>
      <Bubble role="user">Do it. Give the move to Dana.</Bubble>
      <Bubble role="ai">Two actions for you to confirm.</Bubble>
      <div className="pt-1" data-testid="ai-proposed-action">
        <ActionPreview actions={HOTSPOT_ANSWER_ACTIONS} onConfirm={() => {}} onCancel={() => {}} />
      </div>
      <p className="text-[11px] text-gray-400 pl-1">Nothing is written until you press Confirm. Then it is logged with your name and the time.</p>
    </div>
    <div className="mt-5 grid sm:grid-cols-2 gap-3">
      <div className="rounded-xl border border-gray-100 bg-white px-4 py-3">
        <div className="flex items-center gap-2 mb-1.5">
          <div className="relative">
            <div className="w-2 h-2 rounded-full bg-red-500" />
            <div className="absolute inset-0 w-2 h-2 rounded-full bg-red-500 animate-ping" />
          </div>
          <span className="text-[10px] font-bold uppercase tracking-wider text-red-500">Ambient voice</span>
        </div>
        <p className="text-[11px] text-gray-500 leading-relaxed">Keeps listening while you work. Weights, flags and tasks queue up for one review at the end.</p>
      </div>
      <div className="rounded-xl border border-gray-100 bg-white px-4 py-3">
        <div className="flex items-center gap-2 mb-1.5">
          <MessageSquare className="w-3.5 h-3.5 text-emerald-600" aria-hidden="true" />
          <span className="text-[10px] font-bold uppercase tracking-wider text-emerald-600">Where you already are</span>
        </div>
        <p className="text-[11px] text-gray-500 leading-relaxed">The same facility tools inside ChatGPT, claude.ai and Cursor through MCP.</p>
      </div>
    </div>
  </div>
);

/* ─── The leash: what the AI may and may not do ─── */
const AI_CONTROLS = [
  { icon: Eye, title: 'Reads freely', detail: 'Questions never touch a record.' },
  { icon: ShieldCheck, title: 'Writes only after you confirm', detail: 'Every action is previewed field by field.' },
  { icon: ClipboardList, title: 'Every action logged', detail: 'Who asked, what changed, and when.' },
  { icon: Lock, title: 'Your data is not used to train models', detail: 'It answers from your facility and teaches nobody else\u2019s.' },
];

/* ─── Showcase panel wrapper ─── */
const ShowcasePanel: React.FC<{ children: React.ReactNode; label: string; accent?: string }> = ({ children, label, accent = 'bg-emerald-500' }) => (
  <div className="bg-white border border-gray-200 rounded-2xl overflow-hidden" style={{ boxShadow: '0 1px 3px rgba(0,0,0,0.04), 0 8px 32px rgba(0,0,0,0.06)' }}>
    <div className={`h-0.5 ${accent}`} />
    <div className="px-5 py-3 border-b border-gray-100 flex items-center gap-2">
      <div className={`w-1.5 h-1.5 rounded-full ${accent}`} />
      <span className="text-xs font-bold text-gray-400 uppercase tracking-wider">{label}</span>
    </div>
    <div className="p-5 overflow-x-auto">{children}</div>
  </div>
);

/* ─── The loop: plan → write → assign → track → ask ─── */
const LOOP = [
  { icon: LayoutGrid, title: 'Plan', sub: 'the cycle', body: 'Rooms, benches, strains and phases on one live map. What is growing where, and what day it is on, without walking over to check.', accent: 'text-emerald-600 bg-emerald-50 border-emerald-100' },
  { icon: BookOpen, title: 'Write', sub: 'it once', body: 'Feeding, IPM, training and environment as a calendar with tracks. The way your best grower runs a cycle becomes the template everyone runs.', accent: 'text-violet-600 bg-violet-50 border-violet-100' },
  { icon: ClipboardList, title: 'Assign', sub: 'by name', body: 'Every task has an owner, a due day and a priority, whether it came from a sentence, a low par level or by hand.', accent: 'text-blue-600 bg-blue-50 border-blue-100' },
  { icon: CheckCircle2, title: 'Track', sub: 'to done', body: 'Completions, health events, weights and moves, each with who and when. Finishing the physical step can fire the digital one.', accent: 'text-amber-600 bg-amber-50 border-amber-100' },
  { icon: MessageSquare, title: 'Ask', sub: 'why', body: 'Type or talk. The AI has read all of it, answers from your own records and proposes the next action for you to confirm.', accent: 'text-red-500 bg-red-50 border-red-100' },
];

/* ─── Downstream modules on the same records ─── */
const DOWNSTREAM = [
  { icon: Scale, label: 'Harvest day', detail: 'Weigh plants by voice, allocate dry vs fresh frozen, flag contamination in the moment.' },
  { icon: Scissors, label: 'Trim sessions', detail: 'Flower, shake, trim and waste per trimmer, per batch. Labor productivity falls out for free.' },
  { icon: FlaskConical, label: 'Extraction', detail: 'Runs start from the SOP template: step check-ins, inputs and outputs, yield by route.' },
  { icon: Package, label: 'Packages', detail: 'Finished inventory with lab states and tags. The compliance trail is built as you work.' },
  { icon: ShoppingCart, label: 'Ordering & supplies', detail: 'Par levels, vendor menus, multi-store POs. A low par becomes a task, not a surprise.' },
  { icon: BarChart3, label: 'Reports & metrics', detail: 'Daily facility metrics and natural-language reports from the same records the floor just wrote.' },
];

/* ─── The people who keep the place running ─── */
const CHAMPIONS = [
  {
    role: 'Head of cultivation',
    asks: 'Who hasn\u2019t done the IPM walk this week?',
    line: 'Knows every room\u2019s day count, what is due this week and who owns it, without walking the floor twice.',
    proof: ['Plant map with health and hot spots', 'SOP calendar per strain', 'Tasks by room, crew and week'],
    accent: 'border-l-emerald-500',
  },
  {
    role: 'Compliance admin',
    asks: 'What did we log in Flower 2 since the flip, and who logged it?',
    line: 'Has the health log, the task trail and the Metrc mirror in one place when the inspector asks.',
    proof: ['Every change with who and when', 'Metrc read sync every 15 minutes', 'Transfers verified case by case'],
    accent: 'border-l-violet-500',
  },
  {
    role: 'Ops manager',
    asks: 'What\u2019s overdue, and what did a pound cost us to trim last week?',
    line: 'Runs the standup from one screen: overdue work, labor per pound, and what the AI flagged overnight.',
    proof: ['Saved task views per team', 'Facility metrics computed daily', 'Ask the AI instead of asking around'],
    accent: 'border-l-blue-500',
  },
];

/* ─── Start free in three steps ─── */
const STEPS = [
  {
    num: '01',
    title: 'Sign up with a work email',
    body: `No card. ${TRIAL_DAYS} days with ${formatCredits(TRIAL_MICROCREDITS)} AI credits to try every workflow, and your data stays put after the trial.`,
  },
  {
    num: '02',
    title: 'Bring your rooms in',
    body: 'Drop a photo of the floor plan and the AI proposes benches and positions. Or upload the room sheet you already keep, or paste a T3 key to mirror Metrc read-only.',
  },
  {
    num: '03',
    title: 'Invite the crew, free',
    body: 'Trimmers, growers and techs join at $0 per seat. Assign the first task today and the floor starts writing the record for you.',
  },
];

/* ─── METRC via Track & Trace Tools ─── */
const METRC_SYNCED = [
  { label: 'Packages', detail: 'Active inventory with tags, quantities and lab testing states.' },
  { label: 'Plants and plant batches', detail: 'Every tagged plant and batch, by room and growth phase.' },
  { label: 'Harvests', detail: 'Open and closed harvests with their wet weights and waste.' },
  { label: 'Items, strains and locations', detail: 'Your METRC catalog becomes the vocabulary the AI works from.' },
];

const METRC_REVIEWED = [
  { label: 'Every write is proposed first', detail: 'Nothing is pushed to METRC without a person confirming the preview.' },
  { label: 'Transfers are verified case by case', detail: 'The manifest picker checks each scanned case against METRC — item, quantity, source lot and lab status — before a transfer is created.' },
  { label: 'Your notes stay yours', detail: 'Contaminant flags, trim data and harvest links live in NeuroCann and are never overwritten by a sync.' },
  { label: 'Set up per facility', detail: 'Connected through a Track & Trace Tools account on your METRC license. Read-only until you decide otherwise.' },
];

const ROADMAP = [
  { label: 'METRC write-back', detail: 'Submit harvests, new packages and adjustments to METRC from NeuroCann. Reads and transfer checks are live today via T3.' },
  { label: 'SOP launches that schedule the week', detail: 'Launch a cultivation SOP on a batch and have its events land as dated, assigned tasks.' },
  { label: 'Assign a task to the AI', detail: 'Routine digital follow-ups run by an AI agent with the same propose-and-confirm trail.' },
  { label: 'Push and SMS reminders', detail: 'Due dates, daily summaries and anomaly alerts where the crew already looks.' },
];

const FAQ: readonly FaqItem[] = [
  ...FRONTLINE_FAQ,
  { q: 'Can I bring what I already have?', a: 'Yes. A photo of a floor plan becomes a bench grid, the room-map workbook you keep becomes a live table map, and a T3 key mirrors plants, packages and harvests from Metrc every 15 minutes.' },
  { q: 'Does the AI change things on its own?', a: 'No. It proposes an action, you see every field, and nothing is written until you confirm. Read-only questions never touch a record.' },
  { q: 'How is my facility\u2019s data kept separate?', a: 'Every record is scoped to your company. Roles and departments decide who sees which module, and financial fields are hidden from people who should not see them.' },
  { q: 'What about Metrc?', a: 'Read sync is live today through Track & Trace Tools, transfers go out through the manifest picker, and each person who writes to Metrc does so under their own login with a writer seat. Write-back for packages and harvests is on the roadmap.' },
];

/** The self-serve CTA, identical wherever it appears on the page. */
const PrimaryCta: React.FC<{ className?: string }> = ({ className = '' }) => {
  const { startTrial, ctaLabelLong } = useStartTrial();
  return (
    <button
      type="button"
      onClick={() => startTrial()}
      className={`group inline-flex items-center justify-center gap-2 bg-emerald-600 hover:bg-emerald-700 text-white font-bold px-8 py-4 rounded-xl transition-all text-sm shadow-lg shadow-emerald-500/20 hover:shadow-emerald-500/30 ${className}`}
    >
      {ctaLabelLong}
      <ArrowRight className="w-4 h-4 transition-transform group-hover:translate-x-0.5" strokeWidth={2.5} aria-hidden="true" />
    </button>
  );
};

/* ─── Main Landing Page ─── */
export const LandingPage: React.FC = () => {
  const { startTrial, ctaLabelLong } = useStartTrial();
  const latestPosts = getLatestPosts(3);

  return (
    <div className="min-h-screen bg-white overflow-x-clip">
      <PublicNav variant="transparent" />

      {/* ═══════════════════ HERO ═══════════════════ */}
      <section className="relative pt-28 pb-20 lg:pt-36 lg:pb-28 px-6 lg:px-8 overflow-hidden">
        <div className="absolute top-0 right-0 w-[1000px] h-[1000px] -translate-y-1/4 translate-x-1/4 pointer-events-none" style={{ background: 'radial-gradient(circle, rgba(59,181,112,0.08) 0%, rgba(59,181,112,0) 65%)' }} />
        <div className="absolute bottom-0 left-0 w-[800px] h-[800px] translate-y-1/4 -translate-x-1/4 pointer-events-none" style={{ background: 'radial-gradient(circle, rgba(28,158,255,0.05) 0%, rgba(28,158,255,0) 65%)' }} />
        <div className="absolute inset-0 pointer-events-none opacity-[0.03]" style={{ backgroundImage: 'linear-gradient(#1A1A1A 1px, transparent 1px), linear-gradient(90deg, #1A1A1A 1px, transparent 1px)', backgroundSize: '64px 64px' }} />
        <div className="max-w-7xl mx-auto relative">
          <div className="grid lg:grid-cols-2 gap-12 lg:gap-8 items-center">
            {/* Hero copy renders at full opacity on first paint; only the demo panel animates in. */}
            <div className="min-w-0">
              <div className="flex items-center gap-3 mb-6">
                <div className="w-10 h-0.5 bg-emerald-500 rounded-full" />
                <p className="text-xs font-bold tracking-[0.2em] uppercase text-emerald-600">
                  For licensed cultivators who get inspected
                </p>
              </div>
              <h1 className="text-[2.75rem] sm:text-6xl lg:text-[4.35rem] font-black text-gray-900 leading-[1.04] sm:leading-[1.02] tracking-tight mb-7">
                Grow better.
                <br className="hidden sm:block" />
                {' '}Grow revenue.
                <br className="hidden sm:block" />
                {' '}<span className="text-emerald-600">Know why.</span>
              </h1>
              <p className="text-lg text-gray-600 leading-relaxed max-w-xl mb-9">
                Every cycle planned, every task with a name on it, every harvest on the record.
                Fewer plants lost and fewer hours spent chasing means more of what you grow reaches the scale.
                And when a room underperforms, you can ask why &mdash; out loud &mdash; and get an answer from your own data.
              </p>
              <div className="flex flex-wrap gap-3">
                <PrimaryCta />
                <Link
                  href={demoPath('hero')}
                  className="inline-flex items-center border-2 border-gray-200 hover:border-gray-900 text-gray-700 hover:text-gray-900 font-bold px-8 py-4 rounded-xl transition-all text-sm"
                >
                  Book a demo
                </Link>
              </div>
              <ul className="flex flex-wrap gap-x-5 gap-y-2 mt-6 text-sm text-gray-500">
                {[
                  `${TRIAL_DAYS}-day trial, no card`,
                  'Unlimited free floor users',
                  `${formatCredits(TRIAL_MICROCREDITS)} AI credits to start`,
                  'Metrc read sync included',
                  'Cancel anytime',
                ].map((t) => (
                  <li key={t} className="inline-flex items-center gap-2">
                    <Check className="w-3.5 h-3.5 text-emerald-600" strokeWidth={3} aria-hidden="true" />
                    {t}
                  </li>
                ))}
              </ul>
            </div>

            <div
              className="min-w-0 flex justify-center lg:justify-end"
              style={{ animation: 'heroFadeIn 0.7s cubic-bezier(0.16,1,0.3,1) both' }}
            >
              <AIChatDemo />
            </div>
          </div>
        </div>
      </section>

      {/* ═══════════════════ 1. CONVERSATIONAL AI ═══════════════════ */}
      <section id="ai" className="relative py-24 lg:py-32 px-6 lg:px-8 bg-gray-50/80 border-y border-gray-100 overflow-hidden">
        <div className="absolute inset-0 pointer-events-none" style={{ background: 'radial-gradient(circle at 80% 30%, rgba(59,181,112,0.05) 0%, transparent 55%), radial-gradient(circle at 20% 70%, rgba(223,91,89,0.04) 0%, transparent 55%)' }} />
        <div className="max-w-7xl mx-auto relative">
          <div className="grid lg:grid-cols-12 gap-10 lg:gap-8 items-start">
            <Reveal className="lg:col-span-7 order-2 lg:order-1" direction="left">
              <ShowcasePanel label="Ask the facility" accent="bg-red-500">
                <MockAskAnything />
              </ShowcasePanel>
            </Reveal>
            <Reveal className="lg:col-span-5 order-1 lg:order-2 lg:sticky lg:top-28" delay={150} direction="right">
              <div className="text-red-500">
                <Eyebrow accent="bg-red-500" label="Ask it out loud" />
              </div>
              <h2 className="text-4xl sm:text-5xl font-black text-gray-900 tracking-tight mb-5">
                Ask the facility.<br /><span className="text-gray-400">Then tell it what to do.</span>
              </h2>
              <p className="text-lg text-gray-500 leading-relaxed mb-7">
                It has read the map, the health log and the task list the crew writes all day, plus the Metrc mirror, so when a room underperforms you get an answer with a bench number in it.
                Say what to do next and it proposes the action, field by field. Type it, or talk with gloves on.
              </p>
              <dl className="grid sm:grid-cols-2 gap-3" data-testid="ai-controls">
                {AI_CONTROLS.map((c) => (
                  <div key={c.title} className="rounded-xl bg-white border border-gray-200 px-4 py-3.5" style={{ boxShadow: '0 1px 3px rgba(0,0,0,0.03)' }}>
                    <dt className="flex items-center gap-2 text-sm font-bold text-gray-900">
                      <c.icon className="w-4 h-4 text-red-500 shrink-0" strokeWidth={2.25} aria-hidden="true" />
                      {c.title}
                    </dt>
                    <dd className="text-xs text-gray-500 leading-relaxed mt-1">{c.detail}</dd>
                  </div>
                ))}
              </dl>
              <p className="mt-6 text-base text-gray-700 leading-relaxed border-l-2 border-red-200 pl-4">
                <span className="font-bold text-gray-900">Why not just ChatGPT?</span> It hasn&apos;t seen your rooms.
              </p>
            </Reveal>
          </div>
        </div>
      </section>

      {/* ═══════════════════ THE LOOP ═══════════════════ */}
      <section id="platform" className="py-20 lg:py-28 px-6 lg:px-8">
        <div className="max-w-7xl mx-auto">
          <Reveal>
            <div className="max-w-2xl mb-14">
              <div className="text-emerald-600">
                <Eyebrow accent="bg-emerald-500" label="How it fits together" />
              </div>
              <h2 className="text-4xl sm:text-5xl font-black text-gray-900 tracking-tight mb-4">
                The grow shouldn&apos;t live in one person&apos;s head.
              </h2>
              <p className="text-lg text-gray-500 leading-relaxed">
                When the way you grow lives in one person&apos;s head, every new hire grows it differently and nobody can prove what happened on Tuesday.
                NeuroCann puts it where the whole crew can run it: the cycle on a map, the procedure on a calendar, the work on a list with names, the proof in the record, and an AI that has read all of it.
              </p>
            </div>
          </Reveal>
          <div className="grid md:grid-cols-2 lg:grid-cols-5 gap-4">
            {LOOP.map((node, i) => (
              <Reveal key={node.title} delay={i * 80} className="h-full">
                <div className="relative bg-white rounded-2xl border border-gray-200 p-6 h-full" style={{ boxShadow: '0 1px 3px rgba(0,0,0,0.03)' }}>
                  <div className={`inline-flex items-center justify-center w-10 h-10 rounded-xl border ${node.accent} mb-5`}>
                    <node.icon className="w-5 h-5" strokeWidth={2.25} aria-hidden="true" />
                  </div>
                  <div className="text-[10px] font-bold uppercase tracking-[0.18em] text-gray-400 mb-1">Step {i + 1}</div>
                  <h3 className="text-xl font-black text-gray-900 leading-tight mb-3">
                    {node.title} <span className="text-gray-400 font-bold">{node.sub}</span>
                  </h3>
                  <p className="text-sm text-gray-500 leading-relaxed">{node.body}</p>
                  {i < LOOP.length - 1 && (
                    <ChevronRight className="hidden lg:block absolute -right-3.5 top-1/2 -translate-y-1/2 w-5 h-5 text-gray-300" aria-hidden="true" />
                  )}
                </div>
              </Reveal>
            ))}
          </div>
          <Reveal delay={450}>
            <p className="text-sm text-gray-500 mt-8 max-w-2xl">
              Then back to the plan: what the crew logged this week changes what the map shows, what the SOP says next, and what the AI suggests tomorrow.
            </p>
          </Reveal>
        </div>
      </section>

      {/* ═══════════════════ 2. CULTIVATION ═══════════════════ */}
      <section id="cultivation" className="py-24 lg:py-32 px-6 lg:px-8 bg-gray-50/80 border-y border-gray-100">
        <div className="max-w-7xl mx-auto">
          <div className="grid lg:grid-cols-12 gap-10 lg:gap-8 items-start">
            <Reveal className="lg:col-span-4 lg:sticky lg:top-28" direction="left">
              <div className="text-emerald-600">
                <Eyebrow accent="bg-emerald-500" label="The plant map" />
              </div>
              <h2 className="text-4xl sm:text-5xl font-black text-gray-900 tracking-tight mb-5">
                See the wet corner before it costs you the room.
              </h2>
              <p className="text-lg text-gray-500 leading-relaxed mb-6">
                Every room with its phase, day count, strain mix and health, and a bench-by-position grid underneath.
                Log bud rot on a plant and the map remembers the spot across cycles, so the corner that went wet in September is flagged in March before the next batch goes in.
              </p>
              <ul className="space-y-2.5 text-sm text-gray-700">
                {[
                  'Bud rot and pest hot spots scored per cell, with a move plan: cull, isolate, relocate, leave empty at the flip',
                  'Fill a room by cohort: feed profile, flower length and stretch sorted for you',
                  'Table rooms straight from the room sheet you already keep',
                  'Grids from a photo of the floor plan',
                ].map((t) => (
                  <li key={t} className="flex gap-3">
                    <Check className="w-4 h-4 text-emerald-600 mt-0.5 shrink-0" strokeWidth={3} aria-hidden="true" />
                    <span>{t}</span>
                  </li>
                ))}
              </ul>
            </Reveal>
            <div className="lg:col-span-8 min-w-0 space-y-4">
              <Reveal delay={100} direction="right">
                <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-3">
                  {[
                    { name: 'Flower 1', phase: 'Flower', strain: 'Wedding Cake', plants: 48, health: 96, day: 'day 45 / 63', phaseColor: 'text-emerald-600 bg-emerald-50' },
                    { name: 'Flower 2', phase: 'Flower', strain: 'OG Kush', plants: 36, health: 72, day: 'day 38 / 63', phaseColor: 'text-emerald-600 bg-emerald-50' },
                    { name: 'Veg A', phase: 'Veg', strain: 'Gelato', plants: 64, health: 98, day: 'day 12', phaseColor: 'text-blue-600 bg-blue-50' },
                    { name: 'Dry 1', phase: 'Dry', strain: 'GDP', plants: 24, health: 100, day: 'day 5 / 10', phaseColor: 'text-amber-600 bg-amber-50' },
                  ].map((room) => (
                    <MockRoomCard key={room.name} {...room} />
                  ))}
                </div>
              </Reveal>
              <Reveal delay={200} direction="right">
                <ShowcasePanel label="Plant map — map view" accent="bg-emerald-500">
                  <MockRoomGrid />
                </ShowcasePanel>
              </Reveal>
            </div>
          </div>
        </div>
      </section>

      {/* ═══════════════════ 3. SOPs ═══════════════════ */}
      <section id="sops" className="py-24 lg:py-32 px-6 lg:px-8">
        <div className="max-w-7xl mx-auto">
          <div className="grid lg:grid-cols-12 gap-10 lg:gap-8 items-center">
            <Reveal className="lg:col-span-8 order-2 lg:order-1" direction="left">
              <ShowcasePanel label="SOP builder — cultivation" accent="bg-violet-500">
                <MockSOPCalendar />
              </ShowcasePanel>
            </Reveal>
            <Reveal className="lg:col-span-4 order-1 lg:order-2" delay={150} direction="right">
              <div className="text-violet-600">
                <Eyebrow accent="bg-violet-500" label="The procedure" />
              </div>
              <h2 className="text-4xl sm:text-5xl font-black text-gray-900 tracking-tight mb-5">
                Write it once.<br />Run it every cycle.
              </h2>
              <p className="text-lg text-gray-500 leading-relaxed mb-6">
                A cultivation SOP is not a flat checklist. It is a calendar: phases across the top, tracks down the side, the feed change, the IPM rhythm, the defoliation week and the environment targets where they belong.
                The way your best grower runs a cycle, on one screen the new hire can read. Nobody reinvents week six.
              </p>
              <ul className="space-y-2.5 text-sm text-gray-700">
                {[
                  'Phase durations, recurring events, spans, critical steps and the supplies each event needs',
                  'Presets so the editor is never blank',
                  'As many templates as you have cycles: the OG Kush calendar and the Gelato calendar stay different on purpose',
                  'Extraction SOPs are step-by-step templates that start real runs with inputs, outputs and yields',
                ].map((t) => (
                  <li key={t} className="flex gap-3">
                    <Check className="w-4 h-4 text-violet-600 mt-0.5 shrink-0" strokeWidth={3} aria-hidden="true" />
                    <span>{t}</span>
                  </li>
                ))}
              </ul>
            </Reveal>
          </div>
        </div>
      </section>

      {/* ═══════════════════ 4. TASKS ═══════════════════ */}
      <section id="tasks" className="py-24 lg:py-32 px-6 lg:px-8 bg-gray-50/80 border-y border-gray-100">
        <div className="max-w-7xl mx-auto">
          <div className="grid lg:grid-cols-12 gap-10 lg:gap-8 items-center">
            <Reveal className="lg:col-span-4" direction="left">
              <div className="text-blue-600">
                <Eyebrow accent="bg-blue-500" label="The work" />
              </div>
              <h2 className="text-4xl sm:text-5xl font-black text-gray-900 tracking-tight mb-5">
                Every task has a name, a due day and a time it was done.
              </h2>
              <p className="text-lg text-gray-500 leading-relaxed mb-6">
                Scouting, cleaning, trellising, calibration, Metrc paperwork. Whatever falls out of a conversation, a voice note or a low par level lands on one person&apos;s list with a due day, not in the group chat.
                When it is closed, the record says who and when.
              </p>
              <div className="grid grid-cols-2 gap-3 mb-6" data-testid="tasks-two-sides">
                <div className="rounded-xl bg-white border border-gray-200 p-4" style={{ boxShadow: '0 1px 3px rgba(0,0,0,0.03)' }}>
                  <div className="flex items-center gap-2 mb-2">
                    <Eye className="w-4 h-4 text-blue-600" strokeWidth={2.25} aria-hidden="true" />
                    <span className="text-[10px] font-bold uppercase tracking-[0.18em] text-gray-400">You</span>
                  </div>
                  <p className="text-sm text-gray-700 leading-relaxed">Know what&apos;s late and who owns it without walking the rooms.</p>
                </div>
                <div className="rounded-xl bg-white border border-gray-200 p-4" style={{ boxShadow: '0 1px 3px rgba(0,0,0,0.03)' }}>
                  <div className="flex items-center gap-2 mb-2">
                    <Smartphone className="w-4 h-4 text-blue-600" strokeWidth={2.25} aria-hidden="true" />
                    <span className="text-[10px] font-bold uppercase tracking-[0.18em] text-gray-400">Crew</span>
                  </div>
                  <p className="text-sm text-gray-700 leading-relaxed">See today&apos;s list, tap done, and photograph what they found on the plant.</p>
                </div>
              </div>
              <ul className="space-y-2.5 text-sm text-gray-700">
                {[
                  'Cards, table and calendar views; saved views per team',
                  'Assign to anyone on the crew, and the crew is free',
                  'Hybrid tasks: finish the physical step and the digital follow-up fires',
                  'Every completion is timestamped and attributed',
                ].map((t) => (
                  <li key={t} className="flex gap-3">
                    <Check className="w-4 h-4 text-blue-600 mt-0.5 shrink-0" strokeWidth={3} aria-hidden="true" />
                    <span>{t}</span>
                  </li>
                ))}
              </ul>
            </Reveal>
            <Reveal className="lg:col-span-8" delay={150} direction="right">
              <ShowcasePanel label="Tasks — cultivation, this week" accent="bg-blue-500">
                <MockTaskBoard />
              </ShowcasePanel>
            </Reveal>
          </div>
        </div>
      </section>

      {/* ═══════════════════ DOWNSTREAM ═══════════════════ */}
      <section className="py-20 lg:py-24 px-6 lg:px-8">
        <div className="max-w-7xl mx-auto">
          <Reveal>
            <div className="flex flex-col lg:flex-row lg:items-end lg:justify-between gap-4 mb-12">
              <div>
                <div className="text-gray-500">
                  <Eyebrow accent="bg-gray-400" label="Harvest, trim, extraction, packages" />
                </div>
                <h2 className="text-4xl sm:text-5xl font-black text-gray-900 tracking-tight">
                  The floor writes the record<br className="hidden sm:block" /> as it works.
                </h2>
              </div>
              <p className="text-lg text-gray-500 leading-relaxed max-w-md lg:text-right">
                Harvest, trim, extraction, packaging and ordering run on the same plants, people and templates. Nothing is typed twice.
              </p>
            </div>
          </Reveal>
          <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {DOWNSTREAM.map((m, i) => (
              <Reveal key={m.label} delay={i * 60} className="h-full">
                <div className="bg-white rounded-xl p-6 border border-gray-200 hover:shadow-md transition-shadow h-full" style={{ boxShadow: '0 1px 3px rgba(0,0,0,0.03)' }}>
                  <m.icon className="w-5 h-5 text-gray-400 mb-4" strokeWidth={2} aria-hidden="true" />
                  <h3 className="text-sm font-black text-gray-900 mb-2">{m.label}</h3>
                  <p className="text-sm text-gray-500 leading-relaxed">{m.detail}</p>
                </div>
              </Reveal>
            ))}
          </div>
        </div>
      </section>

      {/* ═══════════════════ METRC VIA T3 ═══════════════════ */}
      <section id="metrc" className="py-20 lg:py-28 px-6 lg:px-8 bg-gray-50/80 border-y border-gray-100">
        <div className="max-w-7xl mx-auto">
          <Reveal>
            <div className="max-w-2xl mb-12">
              <div className="text-violet-600">
                <Eyebrow accent="bg-violet-500" label="METRC" />
              </div>
              <h2 className="text-4xl sm:text-5xl font-black text-gray-900 tracking-tight mb-4">
                Synced today.<br />You still press send.
              </h2>
              <p className="text-lg text-gray-600 leading-relaxed">
                NeuroCann mirrors your license from METRC through a Track &amp; Trace Tools (T3) account every 15 minutes, so the tags, packages and harvests the state already knows about are the ones you work from and you never type a tag twice.
                Nothing goes the other way until a person has read the preview and pressed send.
              </p>
            </div>
          </Reveal>
          <div className="grid lg:grid-cols-2 gap-4 lg:gap-6">
            <Reveal delay={100}>
              <div className="bg-white rounded-2xl border border-gray-200 h-full overflow-hidden" style={{ boxShadow: '0 1px 3px rgba(0,0,0,0.04), 0 8px 32px rgba(0,0,0,0.05)' }}>
                <div className="h-0.5 bg-emerald-500" />
                <div className="p-7">
                  <div className="flex items-center gap-2 mb-5">
                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                    <h3 className="text-xs font-bold text-emerald-700 uppercase tracking-wider">Synced today</h3>
                  </div>
                  <ul className="space-y-4">
                    {METRC_SYNCED.map((row) => (
                      <li key={row.label} className="flex gap-3">
                        <Check className="w-4 h-4 text-emerald-600 mt-1 shrink-0" strokeWidth={3} aria-hidden="true" />
                        <div>
                          <div className="text-sm font-black text-gray-900">{row.label}</div>
                          <p className="text-sm text-gray-500 leading-relaxed">{row.detail}</p>
                        </div>
                      </li>
                    ))}
                  </ul>
                </div>
              </div>
            </Reveal>
            <Reveal delay={200}>
              <div className="bg-white rounded-2xl border border-gray-200 h-full overflow-hidden" style={{ boxShadow: '0 1px 3px rgba(0,0,0,0.04), 0 8px 32px rgba(0,0,0,0.05)' }}>
                <div className="h-0.5 bg-amber-500" />
                <div className="p-7">
                  <div className="flex items-center gap-2 mb-5">
                    <span className="w-1.5 h-1.5 rounded-full bg-amber-500" />
                    <h3 className="text-xs font-bold text-amber-700 uppercase tracking-wider">You still review</h3>
                  </div>
                  <ul className="space-y-4">
                    {METRC_REVIEWED.map((row) => (
                      <li key={row.label} className="flex gap-3">
                        <Eye className="w-4 h-4 text-amber-600 mt-1 shrink-0" strokeWidth={2.5} aria-hidden="true" />
                        <div>
                          <div className="text-sm font-black text-gray-900">{row.label}</div>
                          <p className="text-sm text-gray-500 leading-relaxed">{row.detail}</p>
                        </div>
                      </li>
                    ))}
                  </ul>
                </div>
              </div>
            </Reveal>
          </div>
          <Reveal delay={300}>
            <p className="text-sm text-gray-500 leading-relaxed max-w-2xl mt-8">
              Outbound transfers leave through the manifest picker: as a T3 Autofill file by default, or submitted to METRC directly once you switch that on. Each person who submits does so under their own Metrc login with a {usd(METRC_SEAT.priceCents)}/month writer seat; everyone else reads the mirror for free.
            </p>
          </Reveal>
        </div>
      </section>

      {/* ═══════════════════ WHO IT'S FOR ═══════════════════ */}
      <section className="py-24 lg:py-32 px-6 lg:px-8">
        <div className="max-w-7xl mx-auto">
          <Reveal>
            <div className="max-w-2xl mb-14">
              <div className="text-emerald-600">
                <Eyebrow accent="bg-emerald-500" label="Who it's for" />
              </div>
              <h2 className="text-4xl sm:text-5xl font-black text-gray-900 tracking-tight mb-4">
                For the person who keeps the place running.
              </h2>
              <p className="text-lg text-gray-500 leading-relaxed">
                The one who signs up becomes the one who knows where everything is. The crew joins free, so the whole facility follows.
              </p>
            </div>
          </Reveal>
          <div className="grid md:grid-cols-3 gap-4">
            {CHAMPIONS.map((c, i) => (
              <Reveal key={c.role} delay={i * 100} className="h-full">
                <div className={`bg-white rounded-2xl p-7 border border-gray-200 border-l-2 ${c.accent} h-full flex flex-col`} style={{ boxShadow: '0 1px 3px rgba(0,0,0,0.03)' }}>
                  <div className="text-[10px] font-bold uppercase tracking-[0.18em] text-gray-400 mb-3">{c.role}</div>
                  <p className="text-lg font-bold text-gray-900 leading-snug mb-3">&ldquo;{c.asks}&rdquo;</p>
                  <p className="text-sm text-gray-500 leading-relaxed mb-6">{c.line}</p>
                  <ul className="mt-auto space-y-2">
                    {c.proof.map((p) => (
                      <li key={p} className="flex gap-2.5 text-sm text-gray-500">
                        <ShieldCheck className="w-4 h-4 text-gray-300 mt-0.5 shrink-0" strokeWidth={2} aria-hidden="true" />
                        {p}
                      </li>
                    ))}
                  </ul>
                </div>
              </Reveal>
            ))}
          </div>
        </div>
      </section>

      {/* ═══════════════════ HOW IT WORKS / START FREE ═══════════════════ */}
      <section id="how-it-works" className="relative py-20 lg:py-28 px-6 lg:px-8 overflow-hidden bg-gray-50/80 border-y border-gray-100">
        <div className="absolute inset-0 pointer-events-none" style={{ background: 'radial-gradient(circle at 20% 50%, rgba(59,181,112,0.04) 0%, transparent 50%), radial-gradient(circle at 80% 50%, rgba(28,158,255,0.04) 0%, transparent 50%)' }} />
        <div className="absolute inset-0 pointer-events-none opacity-[0.02]" style={{ backgroundImage: 'linear-gradient(#1A1A1A 1px, transparent 1px), linear-gradient(90deg, #1A1A1A 1px, transparent 1px)', backgroundSize: '64px 64px' }} />
        <div className="max-w-7xl mx-auto relative">
          <Reveal>
            <div className="flex flex-col lg:flex-row lg:items-end lg:justify-between gap-6 mb-14">
              <div>
                <div className="text-emerald-600">
                  <Eyebrow accent="bg-emerald-500" label="How it works" />
                </div>
                <h2 className="text-4xl sm:text-5xl font-black text-gray-900 tracking-tight max-w-md">
                  On your floor<br />this afternoon.
                </h2>
              </div>
              <PrimaryCta />
            </div>
          </Reveal>

          <div className="grid md:grid-cols-3 gap-12 md:gap-10">
            {STEPS.map((step, i) => {
              const accents = ['border-emerald-500', 'border-blue-500', 'border-amber-500'];
              const numColors = ['text-emerald-200', 'text-blue-200', 'text-amber-200'];
              return (
                <Reveal key={step.num} delay={i * 120}>
                  <div className={`border-l-2 ${accents[i]} pl-8`}>
                    <span className={`text-6xl font-black ${numColors[i]} block mb-5 select-none`}>{step.num}</span>
                    <h3 className="text-xl font-black text-gray-900 mb-3">{step.title}</h3>
                    <p className="text-base text-gray-500 leading-relaxed">{step.body}</p>
                  </div>
                </Reveal>
              );
            })}
          </div>

          <Reveal delay={250}>
            <p className="mt-12 text-2xl sm:text-3xl font-black text-gray-900 tracking-tight">
              Pick one room. <span className="text-emerald-600">Run it this week.</span>
            </p>
            <p className="text-sm text-gray-500 mt-2 max-w-xl">
              You don&apos;t have to move the facility over. One room, one calendar and this week&apos;s tasks is enough to see whether the crew closes them.
            </p>
          </Reveal>

          <Reveal delay={300}>
            <div className="mt-10 rounded-2xl bg-white border border-gray-200 p-6 sm:p-8 grid md:grid-cols-[1fr_auto] gap-6 items-center" style={{ boxShadow: '0 1px 3px rgba(0,0,0,0.03)' }}>
              <div>
                <div className="flex items-center gap-2 mb-2">
                  <Users className="w-4 h-4 text-emerald-600" strokeWidth={2.5} aria-hidden="true" />
                  <span className="text-xs font-bold uppercase tracking-wider text-emerald-700">Simple pricing</span>
                </div>
                <p className="text-2xl sm:text-3xl font-black text-gray-900 tracking-tight">
                  {usd(PLANS.workspace_monthly.priceCents)}<span className="text-base text-gray-400 font-bold">/month</span> for the facility.
                  <span className="text-gray-400"> Floor users free.</span>
                </p>
                <p className="text-sm text-gray-500 mt-2">
                  {formatCredits(INCLUDED_MONTHLY_MICROCREDITS)} AI credits a month included. {usd(METRC_SEAT.priceCents)}/month per person who writes to Metrc. Cancel anytime.
                </p>
              </div>
              <Link href={PRICING_PATH} className="group inline-flex items-center gap-2 text-sm font-bold text-gray-900 hover:text-emerald-600 transition-colors whitespace-nowrap">
                See pricing
                <ArrowRight className="w-4 h-4 transition-transform group-hover:translate-x-0.5" strokeWidth={2.5} aria-hidden="true" />
              </Link>
            </div>
          </Reveal>
        </div>
      </section>

      {/* ═══════════════════ FAQ + ROADMAP ═══════════════════ */}
      <section id="faq" className="py-20 lg:py-28 px-6 lg:px-8">
        <div className="max-w-7xl mx-auto grid lg:grid-cols-12 gap-12 lg:gap-16">
          <div className="lg:col-span-7 min-w-0">
            <Reveal>
              <div className="text-violet-600">
                <Eyebrow accent="bg-violet-500" label="Questions" />
              </div>
              <h2 className="text-4xl sm:text-5xl font-black text-gray-900 tracking-tight mb-10">Straight answers.</h2>
            </Reveal>
            <div className="grid sm:grid-cols-2 gap-x-10 gap-y-8">
              {FAQ.map((item, i) => (
                <Reveal key={item.q} delay={i * 60}>
                  <h3 className="text-base font-bold text-gray-900 mb-2">{item.q}</h3>
                  <p className="text-sm text-gray-500 leading-relaxed">{item.a}</p>
                </Reveal>
              ))}
            </div>
          </div>
          <div className="lg:col-span-5">
            <Reveal delay={150}>
              <div className="text-gray-400">
                <Eyebrow accent="bg-gray-300" label="On the roadmap" />
              </div>
              <h2 className="text-2xl font-black text-gray-900 tracking-tight mb-6">What we say is next, not what is live.</h2>
            </Reveal>
            <div className="space-y-3">
              {ROADMAP.map((cap, i) => (
                <Reveal key={cap.label} delay={200 + i * 60}>
                  <div className="bg-white/60 rounded-xl p-5 border border-gray-100 border-l-2 border-l-gray-300 border-dashed" style={{ boxShadow: '0 1px 3px rgba(0,0,0,0.02)' }}>
                    <div className="flex items-center gap-2 mb-1.5">
                      <h3 className="text-sm font-black text-gray-600">{cap.label}</h3>
                      <span className="text-[9px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded bg-gray-100 text-gray-400">Soon</span>
                    </div>
                    <p className="text-sm text-gray-500 leading-relaxed">{cap.detail}</p>
                  </div>
                </Reveal>
              ))}
            </div>
          </div>
        </div>
      </section>

      {/* ═══════════════════ FROM THE BLOG ═══════════════════ */}
      {latestPosts.length > 0 && (
        <section id="blog" className="py-20 lg:py-24 px-6 lg:px-8 bg-gray-50/80 border-t border-gray-100">
          <div className="max-w-7xl mx-auto">
            <Reveal>
              <div className="flex flex-col lg:flex-row lg:items-end lg:justify-between gap-4 mb-12">
                <div>
                  <div className="text-emerald-600">
                    <Eyebrow accent="bg-emerald-500" label="From the blog" />
                  </div>
                  <h2 className="text-4xl sm:text-5xl font-black text-gray-900 tracking-tight">
                    Notes from the floor.
                  </h2>
                </div>
                <Link
                  href={BLOG_BASE_PATH}
                  className="group inline-flex items-center gap-2 text-sm font-bold text-gray-900 hover:text-emerald-600 transition-colors"
                >
                  All posts
                  <span className="inline-block transition-transform group-hover:translate-x-0.5">&rarr;</span>
                </Link>
              </div>
            </Reveal>
            <div className="grid md:grid-cols-3 gap-4">
              {latestPosts.map((post, i) => (
                <Reveal key={post.slug} delay={i * 80} className="h-full">
                  <BlogCard post={post} />
                </Reveal>
              ))}
            </div>
          </div>
        </section>
      )}

      {/* ═══════════════════ CLOSING CTA ═══════════════════ */}
      <section className="relative py-24 lg:py-28 px-6 lg:px-8 bg-gray-950 overflow-hidden">
        <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-[800px] h-[400px] pointer-events-none" style={{ background: 'radial-gradient(ellipse, rgba(59,181,112,0.12) 0%, transparent 70%)' }} />
        <div className="absolute inset-0 pointer-events-none opacity-[0.04]" style={{ backgroundImage: 'linear-gradient(#fff 1px, transparent 1px), linear-gradient(90deg, #fff 1px, transparent 1px)', backgroundSize: '64px 64px' }} />
        <Reveal>
          <div className="max-w-7xl mx-auto text-center relative">
            <NeurocannLogo className="w-14 h-14 mx-auto mb-10" stroke="#3BB570" />
            <h2 className="text-4xl sm:text-5xl lg:text-6xl font-black text-white tracking-tight mb-5">
              Grown from necessity.
              <br />
              <span className="text-emerald-400">Cultivated for cannabis.</span>
            </h2>
            <p className="text-lg text-gray-400 max-w-lg mx-auto mb-12">
              Built by operators who&apos;ve managed rooms, run harvests and trimmed alongside their crews. Start with one room and one SOP; the rest of the facility follows.
            </p>
            <div className="flex flex-wrap justify-center gap-4">
              <button
                type="button"
                onClick={() => startTrial()}
                className="group inline-flex items-center gap-2 bg-emerald-500 hover:bg-emerald-400 text-gray-950 font-bold px-10 py-4 rounded-xl transition-all text-sm shadow-lg shadow-emerald-500/25 hover:shadow-emerald-500/40"
              >
                {ctaLabelLong}
                <ArrowRight className="w-4 h-4 transition-transform group-hover:translate-x-0.5" strokeWidth={2.5} aria-hidden="true" />
              </button>
              <Link
                href={demoPath('footer-cta')}
                className="inline-flex items-center border-2 border-gray-700 hover:border-gray-500 text-gray-300 hover:text-white font-bold px-10 py-4 rounded-xl transition-all text-sm"
              >
                Book a demo
              </Link>
            </div>
            <p className="text-sm text-gray-500 leading-relaxed max-w-md mx-auto mt-8">
              A demo is thirty minutes with someone who has run rooms. Your facility in the product, no slides.
            </p>
          </div>
        </Reveal>
      </section>

      <PublicFooter />

      <style>{`
        @keyframes heroFadeIn {
          from { opacity: 0; transform: translateY(20px); }
          to { opacity: 1; transform: translateY(0); }
        }
        .scrollbar-hide::-webkit-scrollbar { display: none; }
        .scrollbar-hide { scrollbar-width: none; -ms-overflow-style: none; }
      `}</style>
    </div>
  );
};

export default LandingPage;
