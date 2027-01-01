import React, { useState, useEffect, useRef } from 'react';
import {
  ArrowRight, BookOpen, Check, CheckCircle2, ChevronRight, ClipboardList, Eye, LayoutGrid,
  MessageSquare, Mic, Repeat, ShieldCheck, Smartphone, Users, Scale, Scissors, FlaskConical,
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
import type { FaqItem } from './public/publicFaq';
import {
  INCLUDED_MONTHLY_MICROCREDITS, METRC_SEAT, PLANS, TRIAL_DAYS, TRIAL_MICROCREDITS, formatCredits,
} from '../../shared/billing/plans';

const usd = (cents: number) => `$${Math.round(cents / 100)}`;
const SCOUTING_TASK = {
  type: 'create_human_task',
  data: { title: 'Recheck bench 3 in Flower 2 for bud rot', category: 'ipm', assignee: 'Dana R.' },
} satisfies ProposedAction;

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
    { type: 'user', text: 'Ask Dana to recheck bench 3 in Flower 2 for bud rot.' },
    { type: 'ai', text: 'Here’s the task for Dana. Check it before adding it to her list.' },
    { type: 'actions', actions: [SCOUTING_TASK] },
    { type: 'pause', ms: 2000 },
    { type: 'confirmed' },
    { type: 'pause', ms: 2400 },
  ],
  // 2. Record a move that has already happened
  [
    { type: 'user', text: 'We moved 24 OG Kush plants from Veg 2 to Flower 1. Update the map.' },
    { type: 'ai', text: 'Here’s the room change for those 24 plants.' },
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
    { type: 'ai', text: 'The second trellis layer and the week-five flush check are overdue.' },
    { type: 'user', text: 'Give the trellis work to Sam.' },
    { type: 'ai', text: 'Here’s the reassignment for review.' },
    {
      type: 'actions',
      actions: [
        { type: 'update_human_task', data: { taskTitle: 'Trellis layer 2 — Flower 1', assignee: 'Sam K.' } },
      ],
    },
    { type: 'pause', ms: 2000 },
    { type: 'confirmed' },
    { type: 'pause', ms: 2400 },
  ],
  // 4. Harvest day by voice
  [
    { type: 'user', text: 'Log 8.4 kilos of wet weight for Wedding Cake #2.' },
    { type: 'ai', text: 'I’ve entered 8,400 grams in the preview.' },
    {
      type: 'actions',
      actions: [
        { type: 'record_wet_weight', data: { harvestIdentifier: 'Wedding Cake #2', weight: 8400 } },
      ],
    },
    { type: 'pause', ms: 2000 },
    { type: 'confirmed' },
    { type: 'pause', ms: 2400 },
  ],
  // 5. Prepare an extraction run from a template
  [
    { type: 'user', text: 'Start a Hash to Rosin run with 2 kg of Wedding Cake bubble hash.' },
    { type: 'ai', text: 'Check the template and starting weight before you start the run.' },
    {
      type: 'actions',
      actions: [
        {
          type: 'start_extraction_run',
          data: {
            strain: 'Wedding Cake',
            templateName: 'Hash to Rosin',
            inputMaterial: 'bubble_hash',
            inputQuantityG: 2000,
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
            <span className="text-xs text-gray-400">Example chat</span>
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
            <span className="text-sm text-gray-500 select-none">Type a message or use the mic</span>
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

/** Example hot spots on a four-bench room map. */
const MockRoomGrid: React.FC = () => {
  const risk: Record<string, number> = {
    '2-5': 0.25, '2-6': 0.45, '2-7': 0.55, '3-5': 0.45, '3-6': 0.9, '3-7': 1, '3-8': 0.8, '4-7': 0.55,
  };
  const benches = [1, 2, 3, 4];
  const positions = [1, 2, 3, 4, 5, 6, 7, 8];
  return (
    <div>
      <div className="flex items-center justify-between mb-4">
        <div>
          <div className="text-sm font-black text-gray-900">Flower Room 2</div>
          <div className="text-[11px] text-gray-400">OG Kush · day 38 of 49 · 4 benches × 8</div>
        </div>
        <span className="text-[10px] font-bold uppercase tracking-wider px-2.5 py-1 rounded-full bg-amber-50 text-amber-600">3 open reports</span>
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
          { label: 'Reported', detail: 'Bench 3, spots 6–8', tone: 'text-red-600 bg-red-50' },
          { label: 'Recheck', detail: 'Bench 3', tone: 'text-amber-600 bg-amber-50' },
          { label: 'Review before flip', detail: 'Bench 3, spots 5–8', tone: 'text-gray-600 bg-gray-100' },
        ].map((m) => (
          <div key={m.label} className="rounded-lg bg-gray-50 px-3 py-2">
            <span className={`text-[9px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded ${m.tone}`}>{m.label}</span>
            <div className="text-[11px] font-bold text-gray-700 mt-1 tabular-nums">{m.detail}</div>
          </div>
        ))}
      </div>
      <p className="mt-3 text-[11px] text-gray-500">The health log shows a report from this corner last cycle, too.</p>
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
          <div className="text-sm font-black text-gray-900">OG Kush cultivation SOP</div>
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
        <span className="inline-flex items-center gap-1.5"><Repeat className="w-3 h-3" aria-hidden="true" /> Repeating step</span>
        <span className="inline-flex items-center gap-1.5"><span className="w-3 h-3 rounded-sm ring-2 ring-red-300 ring-offset-1" aria-hidden="true" /> Critical step</span>
        <span className="inline-flex items-center gap-1.5"><Package className="w-3 h-3" aria-hidden="true" /> Supplies</span>
        <span className="inline-flex items-center gap-1.5"><Sparkles className="w-3 h-3" aria-hidden="true" /> Presets</span>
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
    { title: 'Scout Veg A for powdery mildew', who: 'DR', tone: 'bg-emerald-100 text-emerald-700', due: 'Today', priority: 'High', pTone: 'bg-red-50 text-red-600', origin: 'voice' },
    { title: 'Trellis layer 2 — Flower 1', who: 'SK', tone: 'bg-blue-100 text-blue-700', due: 'Tomorrow', priority: 'Medium', pTone: 'bg-amber-50 text-amber-600', origin: 'chat' },
    { title: 'Defoliation — Flower 2, benches 3–4', who: 'B', tone: 'bg-violet-100 text-violet-700', due: 'Fri', priority: 'Medium', pTone: 'bg-amber-50 text-amber-600', origin: 'chat' },
    { title: 'Check rockwool stock', who: 'MA', tone: 'bg-amber-100 text-amber-700', due: 'Mon', priority: 'Low', pTone: 'bg-gray-100 text-gray-500', origin: 'supplies' },
    { title: SCOUTING_TASK.data.title, who: 'DR', tone: 'bg-emerald-100 text-emerald-700', due: 'Done', priority: 'Done', pTone: 'bg-emerald-50 text-emerald-600', origin: 'chat', done: true },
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
      <Bubble role="user">Where did we log bud rot in Flower 2?</Bubble>
      <Bubble role="ai">
        There are three reports on bench 3, spots 6 through 8. The same corner came up last cycle. The log shows where it was reported, not what caused it.
        <div className="mt-2 text-[10px] font-bold uppercase tracking-wider text-gray-500">Source: plant health log</div>
      </Bubble>
      <Bubble role="user">Ask Dana to recheck that bench.</Bubble>
      <Bubble role="ai">Here’s the task for Dana.</Bubble>
      <div className="pt-1" data-testid="ai-proposed-action">
        <ActionPreview actions={[SCOUTING_TASK]} onConfirm={() => {}} onCancel={() => {}} />
      </div>
      <p className="text-[11px] text-gray-500 pl-1">In the app, Confirm adds the task to Dana’s list. It doesn’t change any plant records.</p>
    </div>
    <div className="mt-5 grid sm:grid-cols-2 gap-3">
      <div className="rounded-xl border border-gray-100 bg-white px-4 py-3">
        <div className="flex items-center gap-2 mb-1.5">
          <Mic className="w-3.5 h-3.5 text-red-500" aria-hidden="true" />
          <span className="text-[10px] font-bold uppercase tracking-wider text-red-500">Voice input</span>
        </div>
        <p className="text-[11px] text-gray-500 leading-relaxed">Tap the mic to dictate a message instead of typing.</p>
      </div>
      <div className="rounded-xl border border-gray-100 bg-white px-4 py-3">
        <div className="flex items-center gap-2 mb-1.5">
          <MessageSquare className="w-3.5 h-3.5 text-emerald-600" aria-hidden="true" />
          <span className="text-[10px] font-bold uppercase tracking-wider text-emerald-600">Chat integrations</span>
        </div>
        <p className="text-[11px] text-gray-500 leading-relaxed">Connect ChatGPT, Claude or Cursor to supported NeuroCann tools through MCP.</p>
      </div>
    </div>
  </div>
);

const AI_CONTROLS = [
  { icon: Eye, title: 'Look up records', detail: 'A lookup can show you an open task or a past health report without changing it.' },
  { icon: ShieldCheck, title: 'Review proposed changes', detail: 'In chat, check the proposed task before you confirm. Cancel if it’s not what you asked for.' },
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

/* ─── Follow a scouting task from the map to shift handoff ─── */
const LOOP = [
  { icon: LayoutGrid, title: 'Check the room map', body: 'The map shows three bud rot reports on bench 3 in Flower 2.', accent: 'text-emerald-600 bg-emerald-50 border-emerald-100' },
  { icon: BookOpen, title: 'Check the SOP', body: 'The lead looks up the scouting instructions for that stage of flower.', accent: 'text-violet-600 bg-violet-50 border-violet-100' },
  { icon: Mic, title: 'Assign a recheck', body: 'The lead dictates a task for Dana, checks the preview and confirms it.', accent: 'text-blue-600 bg-blue-50 border-blue-100' },
  { icon: CheckCircle2, title: 'Check the bench', body: 'Dana opens her task list, checks the plants and marks the task done.', accent: 'text-amber-600 bg-amber-50 border-amber-100' },
  { icon: ClipboardList, title: 'Review at handoff', body: 'The lead sees the recheck marked done and looks for any work still open.', accent: 'text-red-500 bg-red-50 border-red-100' },
];

/* ─── Downstream modules on the same records ─── */
const DOWNSTREAM = [
  { icon: Scale, label: 'Harvest day', detail: 'Record wet weights by voice, flag contamination, and split a harvest between dry and fresh frozen.' },
  { icon: Scissors, label: 'Trim sessions', detail: 'Track flower, shake, trim and waste by batch and trimmer.' },
  { icon: FlaskConical, label: 'Extraction', detail: 'Start a run from a template and record what went in, what came out and the yield.' },
  { icon: Package, label: 'Packages', detail: 'Look up inventory by tag and check lab status on synced Metrc packages.' },
  { icon: ShoppingCart, label: 'Ordering & supplies', detail: 'Set stock minimums for supplies and build purchase orders from vendor lists.' },
  { icon: BarChart3, label: 'Reports & metrics', detail: 'Review daily facility metrics or ask for a report in chat.' },
];

/* ─── The people who keep the place running ─── */
const CHAMPIONS = [
  {
    role: 'Head of cultivation',
    focus: 'Plan the next round of room work',
    line: 'Check where each batch is in the cycle, then use the SOP calendar to plan work for the week.',
    tools: ['Room and bench maps', 'SOP templates by strain', 'Task assignments'],
    accent: 'border-l-emerald-500',
  },
  {
    role: 'Compliance admin',
    focus: 'Check records before a transfer',
    line: 'Look up the source lot and lab status, then check scanned cases against the pick list.',
    tools: ['Synced Metrc inventory', 'Package and lot lookup', 'Manifest picker'],
    accent: 'border-l-violet-500',
  },
  {
    role: 'Ops manager',
    focus: 'Review work at shift handoff',
    line: 'Check what’s still open, then review trim totals and labor for the last batch.',
    tools: ['Saved task views', 'Trim session totals', 'Daily facility metrics'],
    accent: 'border-l-blue-500',
  },
];

/* ─── Start free in three steps ─── */
const STEPS = [
  {
    num: '01',
    title: 'Sign up with a work email',
    body: `Start a ${TRIAL_DAYS}-day trial without a credit card. The trial includes ${formatCredits(TRIAL_MICROCREDITS)} starter AI credits.`,
  },
  {
    num: '02',
    title: 'Set up a room',
    body: 'Add a room yourself, import a room-map workbook, or upload a floor plan and review the suggested layout.',
  },
  {
    num: '03',
    title: 'Invite the crew',
    body: 'There’s no per-seat charge for floor users. Assign a task and have the crew check it off when they finish.',
  },
];

/* ─── METRC via Track & Trace Tools ─── */
const METRC_SYNCED = [
  { label: 'Packages', detail: 'Inventory tags, quantities and lab status.' },
  { label: 'Plants and plant batches', detail: 'Tagged plants and batches by room and growth phase.' },
  { label: 'Harvests', detail: 'Open and closed harvests with their wet weights and waste.' },
  { label: 'Items, strains and locations', detail: 'The catalog and room names from your connected license.' },
];

const METRC_REVIEWED = [
  { label: 'Case checks', detail: 'The picker compares the item, quantity, source lot and lab status for each scanned case.' },
  { label: 'File export or direct submit', detail: 'Export a T3 Autofill file, or review and submit from the picker if live transfers are enabled and you have permission.' },
  { label: 'NeuroCann records', detail: 'The sync leaves your health flags, trim data and harvest links in place.' },
  { label: 'Read-only by default', detail: 'Connecting a T3 account doesn’t enable transfer submission on its own.' },
];

const ROADMAP = [
  { label: 'Metrc harvest and package writes', detail: 'Submit harvests, new packages and adjustments to Metrc from NeuroCann.' },
  { label: 'Task scheduling from cultivation SOPs', detail: 'Use a batch’s SOP calendar to schedule and assign its steps.' },
  { label: 'AI task assignments', detail: 'Assign a digital follow-up to the AI and review its proposed changes.' },
  { label: 'Push and SMS reminders', detail: 'Get due-date reminders, daily summaries and alerts by push notification or text.' },
];

const FAQ: readonly FaqItem[] = [
  {
    q: 'Do we pay for every employee?',
    a: `No. The workspace is ${usd(PLANS.workspace_monthly.priceCents)} per month on the monthly plan. Invite as many floor users as you need at no extra charge. A Metrc writer seat costs ${usd(METRC_SEAT.priceCents)} per month per person.`,
  },
  { q: 'What does the crew see?', a: 'Crew members can open their task list on a phone, check what’s due, and mark work done.' },
  { q: 'Will I be charged when the trial ends?', a: `No. You don’t enter a card to start. After ${TRIAL_DAYS} days, choose a paid plan if you want to keep editing.` },
  { q: 'Can I use the room sheets we already have?', a: 'Yes, if your workbook has a room map and a matching health report. You can also upload a floor plan and review the bench layout it suggests before saving.' },
  { q: 'What happens to my records after the trial?', a: 'If you don’t subscribe, your workspace becomes read-only. You can subscribe later to resume editing.' },
  { q: 'What can I ask in chat?', a: 'Try asking what’s overdue or where bud rot was reported in a room. To assign follow-up work, ask for a task and review the preview before confirming.' },
  { q: 'Do cultivation SOPs create tasks?', a: 'Not yet. You can write and reuse the SOP calendar today. Assign its work separately from the task list or by asking in chat.' },
  { q: 'What if the AI gets something wrong?', a: 'If it picks the wrong room or person, cancel the preview. Ask again or enter the task yourself. Your crew still checks the plants and decides what to do.' },
  { q: 'Who can see my facility’s records?', a: 'Facility records are scoped to your company. A user’s role and access settings can limit what they see.' },
  { q: 'Do we still need Metrc?', a: 'Yes. NeuroCann can read from Metrc through T3 and help prepare outbound transfers. Harvest and package write-back are planned, not available today.' },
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
                  Cultivation management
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
                NeuroCann is software for licensed cannabis growers. See what happened in each room, who’s assigned to follow up, and what’s still open. Ask by voice or chat to pull up records or have the AI draft a task for review. Your team decides what to do.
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
                  'Metrc read sync with T3',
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
              <ShowcasePanel label="Example chat" accent="bg-red-500">
                <MockAskAnything />
              </ShowcasePanel>
            </Reveal>
            <Reveal className="lg:col-span-5 order-1 lg:order-2 lg:sticky lg:top-28" delay={150} direction="right">
              <div className="text-red-500">
                <Eyebrow accent="bg-red-500" label="Voice and chat" />
              </div>
              <h2 className="text-4xl sm:text-5xl font-black text-gray-900 tracking-tight mb-5">
                Look up records and draft tasks
              </h2>
              <p className="text-lg text-gray-500 leading-relaxed mb-7">
                Type a question or tap the mic to dictate it. If you ask where bud rot was reported in Flower 2, the AI can look up the notes. If you want someone to recheck the bench, ask it to draft a task for you to review.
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
                <Eyebrow accent="bg-emerald-500" label="Cultivation workflow" />
              </div>
              <h2 className="text-4xl sm:text-5xl font-black text-gray-900 tracking-tight mb-4">
                From a room report to a crew task
              </h2>
              <p className="text-lg text-gray-500 leading-relaxed">
                A health report tells you where the crew saw a problem. The task list shows who’s checking it and whether they’ve marked it done. Here’s how that works in Flower 2.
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
                    {node.title}
                  </h3>
                  <p className="text-sm text-gray-500 leading-relaxed">{node.body}</p>
                  {i < LOOP.length - 1 && (
                    <ChevronRight className="hidden lg:block absolute -right-3.5 top-1/2 -translate-y-1/2 w-5 h-5 text-gray-300" aria-hidden="true" />
                  )}
                </div>
              </Reveal>
            ))}
          </div>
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
                Room maps and plant health
              </h2>
              <p className="text-lg text-gray-500 leading-relaxed mb-6">
                See what’s in the room, what day it’s on, and where the crew reported a problem. You can compare the current map with past health reports to see whether the same bench keeps coming up.
              </p>
              <ul className="space-y-2.5 text-sm text-gray-700">
                {[
                  'Map health reports to individual plant positions or score whole tables',
                  'Group plants by feed profile, flowering time and stretch when planning a layout',
                  'Import tables and health scores from a room-map workbook',
                  'Review suggested benches and positions from a floor plan',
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
                    { name: 'Flower 2', phase: 'Flower', strain: 'OG Kush', plants: 32, health: 72, day: 'day 38 / 49', phaseColor: 'text-emerald-600 bg-emerald-50' },
                    { name: 'Veg A', phase: 'Veg', strain: 'Gelato', plants: 64, health: 98, day: 'day 12', phaseColor: 'text-blue-600 bg-blue-50' },
                    { name: 'Dry 1', phase: 'Dry', strain: 'GDP', plants: 24, health: 100, day: 'day 5 / 10', phaseColor: 'text-amber-600 bg-amber-50' },
                  ].map((room) => (
                    <MockRoomCard key={room.name} {...room} />
                  ))}
                </div>
              </Reveal>
              <Reveal delay={200} direction="right">
                <ShowcasePanel label="Example room map" accent="bg-emerald-500">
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
                <Eyebrow accent="bg-violet-500" label="SOP builder" />
              </div>
              <h2 className="text-4xl sm:text-5xl font-black text-gray-900 tracking-tight mb-5">
                Cultivation SOPs
              </h2>
              <p className="text-lg text-gray-500 leading-relaxed mb-6">
                Write the procedure as a calendar the crew can refer to. Put feeding, pest scouting, plant training and room settings on separate rows so it’s clear when each step belongs.
              </p>
              <ul className="space-y-2.5 text-sm text-gray-700">
                {[
                  'Set phase lengths, add recurring events and mark critical steps',
                  'List the supplies needed for a step',
                  'Start from a preset and keep separate calendars for strains that need different schedules',
                  'Use a separate extraction template to start a run and record inputs and outputs',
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
                <Eyebrow accent="bg-blue-500" label="Task management" />
              </div>
              <h2 className="text-4xl sm:text-5xl font-black text-gray-900 tracking-tight mb-5">
                Shift assignments and follow-up
              </h2>
              <p className="text-lg text-gray-500 leading-relaxed mb-6">
                Assign scouting, cleaning or trellis work and give it a due date. At handoff, check what the crew marked done and what still needs someone’s attention.
              </p>
              <div className="grid grid-cols-2 gap-3 mb-6" data-testid="tasks-two-sides">
                <div className="rounded-xl bg-white border border-gray-200 p-4" style={{ boxShadow: '0 1px 3px rgba(0,0,0,0.03)' }}>
                  <div className="flex items-center gap-2 mb-2">
                    <Eye className="w-4 h-4 text-blue-600" strokeWidth={2.25} aria-hidden="true" />
                    <span className="text-[10px] font-bold uppercase tracking-[0.18em] text-gray-400">Lead</span>
                  </div>
                  <p className="text-sm text-gray-700 leading-relaxed">Check overdue work and who it’s assigned to.</p>
                </div>
                <div className="rounded-xl bg-white border border-gray-200 p-4" style={{ boxShadow: '0 1px 3px rgba(0,0,0,0.03)' }}>
                  <div className="flex items-center gap-2 mb-2">
                    <Smartphone className="w-4 h-4 text-blue-600" strokeWidth={2.25} aria-hidden="true" />
                    <span className="text-[10px] font-bold uppercase tracking-[0.18em] text-gray-400">Crew</span>
                  </div>
                  <p className="text-sm text-gray-700 leading-relaxed">Open the task list on a phone and mark work done.</p>
                </div>
              </div>
              <ul className="space-y-2.5 text-sm text-gray-700">
                {[
                  'Switch between cards, a table and a calendar',
                  'Save a filtered view for the work you check regularly',
                  'If a task has a linked record update, review it when marking the task done',
                ].map((t) => (
                  <li key={t} className="flex gap-3">
                    <Check className="w-4 h-4 text-blue-600 mt-0.5 shrink-0" strokeWidth={3} aria-hidden="true" />
                    <span>{t}</span>
                  </li>
                ))}
              </ul>
            </Reveal>
            <Reveal className="lg:col-span-8" delay={150} direction="right">
              <ShowcasePanel label="Example cultivation task list" accent="bg-blue-500">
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
                  <Eyebrow accent="bg-gray-400" label="Facility operations" />
                </div>
                <h2 className="text-4xl sm:text-5xl font-black text-gray-900 tracking-tight">
                  Harvest and post-harvest work
                </h2>
              </div>
              <p className="text-lg text-gray-500 leading-relaxed max-w-md lg:text-right">
                Record weights on harvest day, then track what comes out of trim and extraction.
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
                <Eyebrow accent="bg-violet-500" label="Track and trace" />
              </div>
              <h2 className="text-4xl sm:text-5xl font-black text-gray-900 tracking-tight mb-4">
                Metrc sync and transfers
              </h2>
              <p className="text-lg text-gray-600 leading-relaxed">
                With a Track &amp; Trace Tools (T3) connection, NeuroCann checks for updates from your Metrc license every 15 minutes. The manifest picker is separate from the read sync and lets you review cases before preparing an outbound transfer.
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
                    <h3 className="text-xs font-bold text-emerald-700 uppercase tracking-wider">Records from Metrc</h3>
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
                    <h3 className="text-xs font-bold text-amber-700 uppercase tracking-wider">Transfer review and setup</h3>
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
              Direct submission requires an authorized Metrc login and a {usd(METRC_SEAT.priceCents)}/month writer seat for the person submitting. You don’t need a writer seat just to read synced records.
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
                Cultivation, compliance and operations teams
              </h2>
              <p className="text-lg text-gray-500 leading-relaxed">
                The grow lead can use the room map to plan the week while the crew works from its task list. Compliance and operations can look up the records they need.
              </p>
            </div>
          </Reveal>
          <div className="grid md:grid-cols-3 gap-4">
            {CHAMPIONS.map((c, i) => (
              <Reveal key={c.role} delay={i * 100} className="h-full">
                <div className={`bg-white rounded-2xl p-7 border border-gray-200 border-l-2 ${c.accent} h-full flex flex-col`} style={{ boxShadow: '0 1px 3px rgba(0,0,0,0.03)' }}>
                  <div className="text-[10px] font-bold uppercase tracking-[0.18em] text-gray-400 mb-3">{c.role}</div>
                  <p className="text-lg font-bold text-gray-900 leading-snug mb-3">{c.focus}</p>
                  <p className="text-sm text-gray-500 leading-relaxed mb-6">{c.line}</p>
                  <ul className="mt-auto space-y-2">
                    {c.tools.map((p) => (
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
                  <Eyebrow accent="bg-emerald-500" label="Getting started" />
                </div>
                <h2 className="text-4xl sm:text-5xl font-black text-gray-900 tracking-tight max-w-md">
                  Set up your workspace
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
              Start with one room
            </p>
            <p className="text-sm text-gray-500 mt-2 max-w-xl">
              Add its SOP and assign this week’s work before setting up the rest of the facility.
            </p>
          </Reveal>

          <Reveal delay={300}>
            <div className="mt-10 rounded-2xl bg-white border border-gray-200 p-6 sm:p-8 grid md:grid-cols-[1fr_auto] gap-6 items-center" style={{ boxShadow: '0 1px 3px rgba(0,0,0,0.03)' }}>
              <div>
                <div className="flex items-center gap-2 mb-2">
                  <Users className="w-4 h-4 text-emerald-600" strokeWidth={2.5} aria-hidden="true" />
                  <span className="text-xs font-bold uppercase tracking-wider text-emerald-700">Workspace pricing</span>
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
                <Eyebrow accent="bg-violet-500" label="Product and trial" />
              </div>
              <h2 className="text-4xl sm:text-5xl font-black text-gray-900 tracking-tight mb-10">Frequently asked questions</h2>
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
                <Eyebrow accent="bg-gray-300" label="Not available yet" />
              </div>
              <h2 className="text-2xl font-black text-gray-900 tracking-tight mb-6">Product roadmap</h2>
            </Reveal>
            <div className="space-y-3">
              {ROADMAP.map((cap, i) => (
                <Reveal key={cap.label} delay={200 + i * 60}>
                  <div className="bg-white/60 rounded-xl p-5 border border-gray-100 border-l-2 border-l-gray-300 border-dashed" style={{ boxShadow: '0 1px 3px rgba(0,0,0,0.02)' }}>
                    <div className="flex items-center gap-2 mb-1.5">
                      <h3 className="text-sm font-black text-gray-600">{cap.label}</h3>
                      <span className="text-[9px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded bg-gray-100 text-gray-500">Planned</span>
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
                    <Eyebrow accent="bg-emerald-500" label="NeuroCann blog" />
                  </div>
                  <h2 className="text-4xl sm:text-5xl font-black text-gray-900 tracking-tight">
                    Recent articles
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
              Try NeuroCann with your crew
            </h2>
            <p className="text-lg text-gray-400 max-w-lg mx-auto mb-12">
              Use the {TRIAL_DAYS}-day trial to set up a room and assign work, or book a demo to see how NeuroCann would fit your facility.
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
          </div>
        </Reveal>
      </section>

      <PublicFooter homepage />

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
