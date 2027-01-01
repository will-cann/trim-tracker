-- ============================================================================
-- 081: Seed default library of best-practice cultivation SOP presets
-- ============================================================================
-- Backfills every existing company with 9 commercial cultivation SOP presets
-- (domain = 'cultivation', is_preset = true). New workspaces receive the exact
-- same library automatically via auth.ts provisioning and get-process-templates.
--
-- Single source of truth: shared/cultivation/presetSops.ts

-- Prevent duplicate cultivation presets per company
CREATE UNIQUE INDEX IF NOT EXISTS idx_process_templates_cultivation_preset
    ON process_templates (company_id, name)
    WHERE is_preset = true AND domain = 'cultivation';

CREATE OR REPLACE FUNCTION _seed_cultivation_sop(
    p_company_id UUID,
    p_name TEXT,
    p_description TEXT,
    p_phase_durations JSONB,
    p_steps JSONB
) RETURNS VOID AS $$
DECLARE
    tmpl_id UUID;
    step JSONB;
    i INT := 1;
BEGIN
    IF EXISTS (
        SELECT 1 FROM process_templates
        WHERE company_id = p_company_id
          AND name = p_name
          AND domain = 'cultivation'
          AND is_preset = true
    ) THEN
        RETURN;
    END IF;

    INSERT INTO process_templates (
        company_id, name, description, process_type,
        domain, phase_durations, is_preset
    )
    VALUES (
        p_company_id, p_name, p_description, 'custom',
        'cultivation', p_phase_durations, true
    )
    RETURNING id INTO tmpl_id;

    FOR step IN SELECT * FROM jsonb_array_elements(p_steps) LOOP
        INSERT INTO process_steps (
            template_id, step_order, name, description,
            est_hands_on_hours, is_optional,
            track, phase, phase_week, phase_day,
            is_span, span_end_week, env_targets,
            task_category, requires_supplies, is_critical, recurrence
        )
        VALUES (
            tmpl_id,
            i,
            step->>'name',
            step->>'description',
            NULLIF(step->>'estHandsOnHours', '')::numeric,
            false,
            step->>'track',
            step->>'phase',
            (step->>'phaseWeek')::int,
            NULLIF(step->>'phaseDay', '')::int,
            COALESCE((step->>'isSpan')::boolean, false),
            NULLIF(step->>'spanEndWeek', '')::int,
            step->'envTargets',
            step->>'taskCategory',
            CASE WHEN step ? 'requiresSupplies' AND jsonb_typeof(step->'requiresSupplies') = 'array'
                 THEN ARRAY(SELECT jsonb_array_elements_text(step->'requiresSupplies'))
                 ELSE NULL END,
            COALESCE((step->>'isCritical')::boolean, false),
            step->'recurrence'
        );
        i := i + 1;
    END LOOP;
END;
$$ LANGUAGE plpgsql;

DO $$
DECLARE
    c RECORD;
BEGIN
FOR c IN SELECT id FROM companies LOOP

-- 1. Indoor Hybrid: 9-Week Coco / Rockwool (Crop Steering)
PERFORM _seed_cultivation_sop(c.id,
    'Indoor Hybrid: 9-Week Coco / Rockwool (Crop Steering)',
    'Commercial mineral-fertigation cycle using vegetative and generative crop steering. Built for 9-week hybrid cultivars in 1–2 gal coco or 6" rockwool blocks under high-intensity LEDs.',
    '{"nursery":2,"vegetative":4,"flowering":9,"drying":2}'::jsonb,
    '[
  {
    "name": "Rooting dome climate",
    "description": "Maintain high humidity under propagation domes for days 1–7, then vent gradually as roots emerge. Keep root-zone heat mat at 76–78°F.",
    "track": "environment",
    "phase": "nursery",
    "phaseWeek": 1,
    "isSpan": true,
    "spanEndWeek": 2,
    "envTargets": {
      "tempDay": "78",
      "tempNight": "74",
      "humidity": "85→70",
      "co2": "600",
      "vpd": "0.5-0.8",
      "light": "18/6",
      "ppfd": "150"
    },
    "taskCategory": "environmental"
  },
  {
    "name": "Veg climate & CO2 ramp",
    "description": "Warm, humid vegetative climate targeting rapid node stacking and root expansion. Ramp PPFD from 400 to 650 umol as canopy fills.",
    "track": "environment",
    "phase": "vegetative",
    "phaseWeek": 1,
    "isSpan": true,
    "spanEndWeek": 4,
    "envTargets": {
      "tempDay": "80",
      "tempNight": "74",
      "humidity": "65",
      "co2": "1000",
      "vpd": "0.9-1.1",
      "light": "18/6",
      "ppfd": "550"
    },
    "taskCategory": "environmental"
  },
  {
    "name": "Early flower (stretch)",
    "description": "12/12 photoperiod with high CO2 and 80–82°F leaf-surface-optimized LED canopy temps. Keep VPD 1.1–1.3 kPa during generative stretch.",
    "track": "environment",
    "phase": "flowering",
    "phaseWeek": 1,
    "isSpan": true,
    "spanEndWeek": 3,
    "envTargets": {
      "tempDay": "80",
      "tempNight": "72",
      "humidity": "58",
      "co2": "1200",
      "vpd": "1.1-1.3",
      "light": "12/12",
      "ppfd": "900"
    },
    "taskCategory": "environmental"
  },
  {
    "name": "Mid flower (bulking)",
    "description": "Peak photosynthesis window. Maximize PPFD (950–1050 umol) with 1200 ppm CO2 while dropping RH to 50% to protect developing colas.",
    "track": "environment",
    "phase": "flowering",
    "phaseWeek": 4,
    "isSpan": true,
    "spanEndWeek": 6,
    "envTargets": {
      "tempDay": "78",
      "tempNight": "70",
      "humidity": "50",
      "co2": "1200",
      "vpd": "1.2-1.4",
      "light": "12/12",
      "ppfd": "1000"
    },
    "taskCategory": "environmental"
  },
  {
    "name": "Late flower (ripen & finish)",
    "description": "Taper temps, RH, CO2, and light intensity to preserve volatile monoterpenes, encourage color expression, and prevent Botrytis in dense colas.",
    "track": "environment",
    "phase": "flowering",
    "phaseWeek": 7,
    "isSpan": true,
    "spanEndWeek": 9,
    "envTargets": {
      "tempDay": "74",
      "tempNight": "65",
      "humidity": "45→42",
      "co2": "600",
      "vpd": "1.3-1.5",
      "light": "12/12",
      "ppfd": "800"
    },
    "taskCategory": "environmental"
  },
  {
    "name": "60/60 slow dry",
    "description": "Complete darkness at 60°F and 60% RH with gentle indirect air circulation (never aim fans directly at hanging branches). Target 10–14 day dry.",
    "track": "environment",
    "phase": "drying",
    "phaseWeek": 1,
    "isSpan": true,
    "spanEndWeek": 2,
    "envTargets": {
      "tempDay": "60",
      "tempNight": "60",
      "humidity": "60",
      "co2": "400",
      "vpd": "0.7-0.8",
      "light": "0/24",
      "ppfd": "0"
    },
    "taskCategory": "environmental"
  },
  {
    "name": "Pre-soak plugs & light clone feed",
    "description": "Condition propagation plugs at pH 5.6 / 1.0–1.2 EC with balanced veg base + rooting hormone. Mist lightly only if plugs dry out.",
    "track": "feeding",
    "phase": "nursery",
    "phaseWeek": 1,
    "taskCategory": "cultivation",
    "estHandsOnHours": 1,
    "requiresSupplies": [
      "Clone Nutrients",
      "pH Down",
      "Rooting Plugs"
    ]
  },
  {
    "name": "Veg fertigation (vegetative steering)",
    "description": "Feed 2.0–2.4 EC, pH 5.8–6.0. Small frequent P1/P2 irrigation shots targeting 15–20% overnight dryback and 10–15% runoff to keep substrate EC steady.",
    "track": "feeding",
    "phase": "vegetative",
    "phaseWeek": 1,
    "taskCategory": "cultivation",
    "estHandsOnHours": 0.75,
    "requiresSupplies": [
      "Veg Base A/B",
      "Cal-Mag",
      "pH Down"
    ],
    "recurrence": {
      "everyWeeks": 1
    }
  },
  {
    "name": "Generative stretch fertigation",
    "description": "Switch to bloom base at 2.6–3.0 EC, pH 5.8–6.0. Larger, fewer P1 shots with 30–35% overnight dryback to build substrate EC (4.0–5.5 mS/cm) and limit internode stretch.",
    "track": "feeding",
    "phase": "flowering",
    "phaseWeek": 1,
    "taskCategory": "cultivation",
    "estHandsOnHours": 1,
    "requiresSupplies": [
      "Bloom Base A/B",
      "pH Down"
    ],
    "recurrence": {
      "everyWeeks": 1
    }
  },
  {
    "name": "Bulking PK ramp (vegetative steering)",
    "description": "Maintain 2.6–2.8 EC with PK booster; lower drybacks to 20–25% with P2 maintenance shots to maximize water uptake and flower swelling.",
    "track": "feeding",
    "phase": "flowering",
    "phaseWeek": 4,
    "taskCategory": "cultivation",
    "estHandsOnHours": 1,
    "requiresSupplies": [
      "Bloom Base A/B",
      "PK Booster",
      "pH Down"
    ]
  },
  {
    "name": "Late-flower EC taper & fade",
    "description": "Step feed EC down (2.0 → 1.5 EC) and shift back to generative drybacks (30%+) to signal senescence and resin ripening.",
    "track": "feeding",
    "phase": "flowering",
    "phaseWeek": 7,
    "taskCategory": "cultivation",
    "estHandsOnHours": 0.75,
    "requiresSupplies": [
      "Finish / Fade Additive",
      "pH Down"
    ]
  },
  {
    "name": "Final flush (pH-balanced water)",
    "description": "Irrigate with plain RO water pH-adjusted to 6.0 (0.0–0.4 EC) for the final 7–10 days. Monitor runoff EC dropping below 1.2 mS/cm.",
    "track": "feeding",
    "phase": "flowering",
    "phaseWeek": 9,
    "taskCategory": "cultivation",
    "estHandsOnHours": 0.5,
    "requiresSupplies": [
      "pH Down"
    ]
  },
  {
    "name": "Top above 5th node",
    "description": "Cleanly pinch/cut apical meristem above the 4th–5th true node using sanitized shears to build 6–8 uniform main tops.",
    "track": "training",
    "phase": "vegetative",
    "phaseWeek": 2,
    "phaseDay": 10,
    "taskCategory": "cultivation",
    "estHandsOnHours": 2,
    "requiresSupplies": [
      "Sanitized Pruning Shears",
      "70% Isopropyl Alcohol"
    ]
  },
  {
    "name": "Pre-flip clean-up & 1st trellis net",
    "description": "Remove weak lower shoots and interior suckers; install first trellis layer 12–14\" above pots and spread branches evenly across squares.",
    "track": "training",
    "phase": "vegetative",
    "phaseWeek": 4,
    "phaseDay": 26,
    "taskCategory": "cultivation",
    "estHandsOnHours": 3,
    "requiresSupplies": [
      "Trellis Netting",
      "Zip Ties"
    ]
  },
  {
    "name": "2nd trellis layer & stretch tuck",
    "description": "Install second support net 14–16\" above the first and guide vigorous stretch tops into empty squares for a flat, even canopy.",
    "track": "training",
    "phase": "flowering",
    "phaseWeek": 2,
    "phaseDay": 12,
    "taskCategory": "cultivation",
    "estHandsOnHours": 2.5,
    "requiresSupplies": [
      "Trellis Netting"
    ]
  },
  {
    "name": "Day 21 defoliation & lollipop",
    "description": "Strip bottom 1/3 of plant (larf/suckers) and remove inward-facing fan leaves shading bud sites. Critical for airflow and reducing PM/Botrytis risk.",
    "track": "training",
    "phase": "flowering",
    "phaseWeek": 3,
    "phaseDay": 21,
    "taskCategory": "cultivation",
    "estHandsOnHours": 4,
    "requiresSupplies": [
      "Pruning Shears",
      "Green Waste Bins"
    ],
    "isCritical": true
  },
  {
    "name": "Day 42 selective defoliation",
    "description": "Remove remaining large fan leaves directly covering lower/mid colas to open light penetration and break up humid microclimates.",
    "track": "training",
    "phase": "flowering",
    "phaseWeek": 6,
    "phaseDay": 42,
    "taskCategory": "cultivation",
    "estHandsOnHours": 3,
    "requiresSupplies": [
      "Pruning Shears",
      "Green Waste Bins"
    ]
  },
  {
    "name": "Root-zone bio-drench & yellow traps",
    "description": "Apply beneficial root inoculant / Bacillus drench to prevent Pythium and fungus gnats. Place fresh yellow sticky cards at canopy height.",
    "track": "ipm",
    "phase": "nursery",
    "phaseWeek": 2,
    "taskCategory": "ipm",
    "estHandsOnHours": 0.75,
    "requiresSupplies": [
      "Yellow Sticky Cards",
      "Beneficial Microbe Drench"
    ]
  },
  {
    "name": "Weekly IPM scout & rotational spray",
    "description": "Inspect lower leaf undersides with 60x loupe, check sticky cards, log findings in Plant Map. Rotate approved OMRI foliar sprays (oils/soaps/biologicals) at lights-off.",
    "track": "ipm",
    "phase": "vegetative",
    "phaseWeek": 1,
    "taskCategory": "ipm",
    "estHandsOnHours": 1.5,
    "requiresSupplies": [
      "60x Loupe",
      "OMRI Foliar Spray",
      "PPE / Respirator"
    ],
    "recurrence": {
      "everyWeeks": 1
    }
  },
  {
    "name": "Final pre-bud preventive foliar",
    "description": "Last foliar treatment before pistils stack (microbial/bio-fungicide only; zero sulfur or heavy oils after week 2). Release predatory mite sachets 48h later.",
    "track": "ipm",
    "phase": "flowering",
    "phaseWeek": 2,
    "taskCategory": "ipm",
    "estHandsOnHours": 1.5,
    "requiresSupplies": [
      "Bio-Fungicide",
      "Predatory Mite Sachets"
    ],
    "isCritical": true
  },
  {
    "name": "No-spray zone (scout & bio-control only)",
    "description": "Strict zero-foliar-spray window through harvest to guarantee clean COA pesticide results. Continue weekly visual scouting and log any Botrytis/PM hotspots on Plant Map.",
    "track": "ipm",
    "phase": "flowering",
    "phaseWeek": 4,
    "isSpan": true,
    "spanEndWeek": 9,
    "taskCategory": "ipm",
    "isCritical": true
  },
  {
    "name": "Cut clones & create immature batch",
    "description": "Take uniform 4–6\" cuttings from certified clean mothers; log immature batch count and mother source in Metrc.",
    "track": "milestone",
    "phase": "nursery",
    "phaseWeek": 1,
    "phaseDay": 1,
    "taskCategory": "compliance",
    "estHandsOnHours": 2,
    "isCritical": true
  },
  {
    "name": "Transplant to veg & apply plant tags",
    "description": "Grade rooted clones (cull weak roots), transplant into veg containers, and attach Metrc plant tags per state height threshold.",
    "track": "milestone",
    "phase": "vegetative",
    "phaseWeek": 1,
    "phaseDay": 1,
    "taskCategory": "compliance",
    "estHandsOnHours": 3,
    "requiresSupplies": [
      "Metrc Plant Tags",
      "Coco / Rockwool Blocks"
    ],
    "isCritical": true
  },
  {
    "name": "Room move & flip to 12/12",
    "description": "Move plants to flower room, record bench positions in Plant Map, verify timer/light-leak seal, and switch schedule to 12/12.",
    "track": "milestone",
    "phase": "flowering",
    "phaseWeek": 1,
    "phaseDay": 1,
    "taskCategory": "cultivation",
    "estHandsOnHours": 3,
    "isCritical": true
  },
  {
    "name": "Trichome maturity & Botrytis audit",
    "description": "Check upper/mid colas under 60x scope (target 85%+ cloudy, 10–15% amber) and inspect dense tops for early bud rot before setting chop date.",
    "track": "milestone",
    "phase": "flowering",
    "phaseWeek": 8,
    "phaseDay": 54,
    "taskCategory": "qc_testing",
    "estHandsOnHours": 1,
    "requiresSupplies": [
      "60x Loupe"
    ]
  },
  {
    "name": "Harvest chop & Metrc wet-weight log",
    "description": "Chop whole plants or large branches, weigh per Metrc plant tag in Harvest Day cockpit, log waste stems, and hang in dry room.",
    "track": "milestone",
    "phase": "flowering",
    "phaseWeek": 9,
    "phaseDay": 63,
    "taskCategory": "harvest",
    "estHandsOnHours": 6,
    "requiresSupplies": [
      "Calibrated Scale",
      "Harvest Bins",
      "Hang Racks"
    ],
    "isCritical": true
  },
  {
    "name": "Dry check (aW) & buck to cure bins",
    "description": "Verify stem snap, 10–12% moisture, and 0.55–0.62 water activity (aW). Buck into food-grade cure bins, record dry weight, and schedule trim.",
    "track": "milestone",
    "phase": "drying",
    "phaseWeek": 2,
    "phaseDay": 12,
    "taskCategory": "harvest",
    "estHandsOnHours": 4,
    "requiresSupplies": [
      "Moisture / aW Meter",
      "Cure Bins",
      "Hygrometers"
    ],
    "isCritical": true
  }
]'::jsonb
);

-- 2. Indoor Indica: 8-Week Fast Finish (Mold-Prevention Focus)
PERFORM _seed_cultivation_sop(c.id,
    'Indoor Indica: 8-Week Fast Finish (Mold-Prevention Focus)',
    'Tuned for compact, heavy-yielding 8-week indica cultivars (Kush, Gelato, GMO crosses) with dense colas prone to Botrytis and powdery mildew. Emphasizes early canopy thinning, aggressive airflow, and lower late-flower humidity.',
    '{"nursery":2,"vegetative":3,"flowering":8,"drying":2}'::jsonb,
    '[
  {
    "name": "Clone dome climate",
    "description": "Keep domes at 85% RH days 1–5, venting aggressively days 6–14 to prevent damping-off on thick indica petioles.",
    "track": "environment",
    "phase": "nursery",
    "phaseWeek": 1,
    "isSpan": true,
    "spanEndWeek": 2,
    "envTargets": {
      "tempDay": "78",
      "tempNight": "74",
      "humidity": "85→68",
      "co2": "600",
      "vpd": "0.6-0.8",
      "light": "18/6",
      "ppfd": "150"
    },
    "taskCategory": "environmental"
  },
  {
    "name": "Compact veg climate",
    "description": "Steady 78–80°F with strong horizontal airflow across wide indica fan leaves so pockets of humidity never stall in the canopy.",
    "track": "environment",
    "phase": "vegetative",
    "phaseWeek": 1,
    "isSpan": true,
    "spanEndWeek": 3,
    "envTargets": {
      "tempDay": "79",
      "tempNight": "73",
      "humidity": "62",
      "co2": "1000",
      "vpd": "1.0-1.1",
      "light": "18/6",
      "ppfd": "550"
    },
    "taskCategory": "environmental"
  },
  {
    "name": "Early flower stretch",
    "description": "Keep lights-off humidity spike under 60% by pre-dehumidifying 30 minutes before sunset.",
    "track": "environment",
    "phase": "flowering",
    "phaseWeek": 1,
    "isSpan": true,
    "spanEndWeek": 3,
    "envTargets": {
      "tempDay": "79",
      "tempNight": "71",
      "humidity": "55",
      "co2": "1200",
      "vpd": "1.2-1.3",
      "light": "12/12",
      "ppfd": "900"
    },
    "taskCategory": "environmental"
  },
  {
    "name": "Dense-cola bulking (low RH)",
    "description": "Drop RH early to 45–48% with under-canopy airflow to prevent moisture trapping inside tight indica buds.",
    "track": "environment",
    "phase": "flowering",
    "phaseWeek": 4,
    "isSpan": true,
    "spanEndWeek": 6,
    "envTargets": {
      "tempDay": "77",
      "tempNight": "68",
      "humidity": "46",
      "co2": "1100",
      "vpd": "1.3-1.5",
      "light": "12/12",
      "ppfd": "950"
    },
    "taskCategory": "environmental"
  },
  {
    "name": "Cool dry finish (color & terps)",
    "description": "10°F day/night differential and 40–42% RH to lock in purple expression, tighten resin heads, and eliminate late-stage Botrytis.",
    "track": "environment",
    "phase": "flowering",
    "phaseWeek": 7,
    "isSpan": true,
    "spanEndWeek": 8,
    "envTargets": {
      "tempDay": "72",
      "tempNight": "62",
      "humidity": "42",
      "co2": "500",
      "vpd": "1.4-1.5",
      "light": "12/12",
      "ppfd": "750"
    },
    "taskCategory": "environmental"
  },
  {
    "name": "Slow dry (dense-bud airflow)",
    "description": "60°F / 58% RH for days 1–3 to pull initial free moisture out of thick colas safely, then hold 60°F / 60% RH through day 12.",
    "track": "environment",
    "phase": "drying",
    "phaseWeek": 1,
    "isSpan": true,
    "spanEndWeek": 2,
    "envTargets": {
      "tempDay": "60",
      "tempNight": "60",
      "humidity": "58→60",
      "co2": "400",
      "vpd": "0.8",
      "light": "0/24",
      "ppfd": "0"
    },
    "taskCategory": "environmental"
  },
  {
    "name": "Rooting feed & silica",
    "description": "Pre-soak plugs at 1.0 EC / pH 5.6 with light monosilicic acid to strengthen cell walls against PM.",
    "track": "feeding",
    "phase": "nursery",
    "phaseWeek": 1,
    "taskCategory": "cultivation",
    "estHandsOnHours": 0.75,
    "requiresSupplies": [
      "Clone Nutrients",
      "Silica Supplement"
    ]
  },
  {
    "name": "Weekly veg feed (balanced N)",
    "description": "2.0–2.2 EC, pH 5.8–6.0. Avoid excess nitrogen on broadleaf indicas to prevent overly leafy canopies.",
    "track": "feeding",
    "phase": "vegetative",
    "phaseWeek": 1,
    "taskCategory": "cultivation",
    "estHandsOnHours": 0.75,
    "requiresSupplies": [
      "Veg Base A/B",
      "Cal-Mag",
      "Silica Supplement"
    ],
    "recurrence": {
      "everyWeeks": 1
    }
  },
  {
    "name": "Bloom transition feed",
    "description": "2.5–2.8 EC bloom base with 25–30% overnight drybacks. Keep irrigation cut off 2–3 hours before lights-off to prevent night transpiration spikes.",
    "track": "feeding",
    "phase": "flowering",
    "phaseWeek": 1,
    "taskCategory": "cultivation",
    "estHandsOnHours": 0.75,
    "requiresSupplies": [
      "Bloom Base A/B",
      "pH Down"
    ],
    "recurrence": {
      "everyWeeks": 1
    }
  },
  {
    "name": "Peak PK swell (W4–W6)",
    "description": "Introduce PK booster at 2.6–2.8 EC while cutting back nitrogen early to keep sugar leaves trim-friendly.",
    "track": "feeding",
    "phase": "flowering",
    "phaseWeek": 4,
    "taskCategory": "cultivation",
    "estHandsOnHours": 0.75,
    "requiresSupplies": [
      "Bloom Base A/B",
      "PK Booster"
    ]
  },
  {
    "name": "7-day plain-water flush",
    "description": "Drop to pH 6.0 plain RO water for the final week so fast-finishing indicas fade cleanly by day 56.",
    "track": "feeding",
    "phase": "flowering",
    "phaseWeek": 8,
    "taskCategory": "cultivation",
    "estHandsOnHours": 0.5,
    "requiresSupplies": [
      "pH Down"
    ]
  },
  {
    "name": "Single top & open center",
    "description": "Top once in week 2 to break apical dominance and prevent one oversized main cola that traps moisture in late flower.",
    "track": "training",
    "phase": "vegetative",
    "phaseWeek": 2,
    "phaseDay": 10,
    "taskCategory": "cultivation",
    "estHandsOnHours": 2,
    "requiresSupplies": [
      "Sanitized Pruning Shears"
    ]
  },
  {
    "name": "Heavy Day 18–20 defol & lollipop",
    "description": "Strip lower 40% of stem and remove overlapping broadleaf fan leaves to establish clear vertical airflow channels before buds close in.",
    "track": "training",
    "phase": "flowering",
    "phaseWeek": 3,
    "phaseDay": 19,
    "taskCategory": "cultivation",
    "estHandsOnHours": 4,
    "requiresSupplies": [
      "Pruning Shears",
      "Green Waste Bins"
    ],
    "isCritical": true
  },
  {
    "name": "Day 38 airflow clean-up",
    "description": "Targeted removal of interior fan leaves touching adjacent colas; verify oscillating and under-canopy fans are unobstructed.",
    "track": "training",
    "phase": "flowering",
    "phaseWeek": 6,
    "phaseDay": 38,
    "taskCategory": "cultivation",
    "estHandsOnHours": 2.5,
    "requiresSupplies": [
      "Pruning Shears"
    ]
  },
  {
    "name": "Weekly PM & mite preventive rotation",
    "description": "Scout leaf undersides and rotate potassium bicarbonate / biological fungicide / botanical oil sprays before flip.",
    "track": "ipm",
    "phase": "vegetative",
    "phaseWeek": 1,
    "taskCategory": "ipm",
    "estHandsOnHours": 1.5,
    "requiresSupplies": [
      "Bio-Fungicide",
      "Potassium Bicarbonate",
      "60x Loupe"
    ],
    "recurrence": {
      "everyWeeks": 1
    }
  },
  {
    "name": "Pre-stack microbial fungicide",
    "description": "Final biological fungicide application (e.g., Bacillus amyloliquefaciens) at lights-off before colas dense up.",
    "track": "ipm",
    "phase": "flowering",
    "phaseWeek": 2,
    "taskCategory": "ipm",
    "estHandsOnHours": 1.5,
    "requiresSupplies": [
      "Bio-Fungicide",
      "PPE / Respirator"
    ],
    "isCritical": true
  },
  {
    "name": "No-spray zone & Botrytis scouting",
    "description": "Zero foliar sprays from week 3 onward. Inspect top colas twice weekly by gently parting buds; immediately log any rot score in Plant Map.",
    "track": "ipm",
    "phase": "flowering",
    "phaseWeek": 3,
    "isSpan": true,
    "spanEndWeek": 8,
    "taskCategory": "ipm",
    "isCritical": true
  },
  {
    "name": "Clone cut & nursery batch log",
    "description": "Take cuttings from clean mothers and record immature plant batch in Metrc.",
    "track": "milestone",
    "phase": "nursery",
    "phaseWeek": 1,
    "phaseDay": 1,
    "taskCategory": "compliance",
    "estHandsOnHours": 2,
    "isCritical": true
  },
  {
    "name": "Veg transplant & Metrc tagging",
    "description": "Transplant rooted clones, space pots generously for airflow, and apply Metrc tags.",
    "track": "milestone",
    "phase": "vegetative",
    "phaseWeek": 1,
    "phaseDay": 1,
    "taskCategory": "compliance",
    "estHandsOnHours": 2.5,
    "requiresSupplies": [
      "Metrc Plant Tags"
    ],
    "isCritical": true
  },
  {
    "name": "Flip to 12/12 & install trellis",
    "description": "Transition room to 12/12 with first trellis net positioned and bench placements mapped.",
    "track": "milestone",
    "phase": "flowering",
    "phaseWeek": 1,
    "phaseDay": 1,
    "taskCategory": "cultivation",
    "estHandsOnHours": 2.5,
    "requiresSupplies": [
      "Trellis Netting"
    ],
    "isCritical": true
  },
  {
    "name": "Pre-harvest Botrytis & trichome check",
    "description": "Audit every table for bud rot (cull/quarantine affected tops before chop) and verify 15–20% amber trichomes.",
    "track": "milestone",
    "phase": "flowering",
    "phaseWeek": 7,
    "phaseDay": 48,
    "taskCategory": "qc_testing",
    "estHandsOnHours": 1.5,
    "isCritical": true
  },
  {
    "name": "Day 56 chop & wet weigh-in",
    "description": "Harvest and break down extra-large colas slightly if needed for safe drying; weigh and record in Metrc.",
    "track": "milestone",
    "phase": "flowering",
    "phaseWeek": 8,
    "phaseDay": 56,
    "taskCategory": "harvest",
    "estHandsOnHours": 5.5,
    "isCritical": true
  },
  {
    "name": "Moisture / aW gate & buck to bins",
    "description": "Confirm 0.55–0.60 aW inside thickest colas before sealing cure bins; log dry weight.",
    "track": "milestone",
    "phase": "drying",
    "phaseWeek": 2,
    "phaseDay": 13,
    "taskCategory": "harvest",
    "estHandsOnHours": 4,
    "requiresSupplies": [
      "Moisture / aW Meter",
      "Cure Bins"
    ],
    "isCritical": true
  }
]'::jsonb
);

-- 3. Indoor Sativa: 11-Week High-Stretch (Double-Trellis SCROG)
PERFORM _seed_cultivation_sop(c.id,
    'Indoor Sativa: 11-Week High-Stretch (Double-Trellis SCROG)',
    'Built for lanky 10–12 week sativa-dominant genetics (Haze, Sour Diesel, Jack Herer lines) that double or triple in height after flip. Uses shorter veg, double SCROG netting, gentler EC, and late-flower heat control to avoid foxtailing.',
    '{"nursery":2,"vegetative":3,"flowering":11,"drying":2}'::jsonb,
    '[
  {
    "name": "Propagation dome climate",
    "description": "Standard rooting environment. Sativa cuttings can take 10–14 days to show full root rings — avoid premature transplant.",
    "track": "environment",
    "phase": "nursery",
    "phaseWeek": 1,
    "isSpan": true,
    "spanEndWeek": 2,
    "envTargets": {
      "tempDay": "78",
      "tempNight": "74",
      "humidity": "85→70",
      "co2": "600",
      "vpd": "0.6-0.8",
      "light": "18/6",
      "ppfd": "150"
    },
    "taskCategory": "environmental"
  },
  {
    "name": "Tight-internode veg climate",
    "description": "Keep day/night differential minimal (≤ 4°F DIF) and strong blue-spectrum LED intensity to discourage early stretching.",
    "track": "environment",
    "phase": "vegetative",
    "phaseWeek": 1,
    "isSpan": true,
    "spanEndWeek": 3,
    "envTargets": {
      "tempDay": "78",
      "tempNight": "74",
      "humidity": "65",
      "co2": "1000",
      "vpd": "0.9-1.1",
      "light": "18/6",
      "ppfd": "600"
    },
    "taskCategory": "environmental"
  },
  {
    "name": "Extended stretch control (W1–W4)",
    "description": "Hold negative/flat DIF (cool morning drop) and strong PPFD through week 4 while vertical elongation completes.",
    "track": "environment",
    "phase": "flowering",
    "phaseWeek": 1,
    "isSpan": true,
    "spanEndWeek": 4,
    "envTargets": {
      "tempDay": "79",
      "tempNight": "73",
      "humidity": "58",
      "co2": "1200",
      "vpd": "1.1-1.3",
      "light": "12/12",
      "ppfd": "900"
    },
    "taskCategory": "environmental"
  },
  {
    "name": "Mid-flower stack & bulk (W5–W8)",
    "description": "Sustained 950 umol PPFD and 50% RH as elongated sativa spears fill in along trellis squares.",
    "track": "environment",
    "phase": "flowering",
    "phaseWeek": 5,
    "isSpan": true,
    "spanEndWeek": 8,
    "envTargets": {
      "tempDay": "77",
      "tempNight": "69",
      "humidity": "50",
      "co2": "1100",
      "vpd": "1.2-1.4",
      "light": "12/12",
      "ppfd": "950"
    },
    "taskCategory": "environmental"
  },
  {
    "name": "Anti-foxtail cool ripen (W9–W11)",
    "description": "Dim fixtures to 700–750 umol and cool canopy to 72°F day / 64°F night so late-ripening sativas finish cleanly instead of throwing fresh white pistils.",
    "track": "environment",
    "phase": "flowering",
    "phaseWeek": 9,
    "isSpan": true,
    "spanEndWeek": 11,
    "envTargets": {
      "tempDay": "72",
      "tempNight": "64",
      "humidity": "45",
      "co2": "500",
      "vpd": "1.3-1.4",
      "light": "12/12",
      "ppfd": "725"
    },
    "taskCategory": "environmental"
  },
  {
    "name": "60/60 slow dry",
    "description": "Airy sativa colas dry faster than dense indicas — inspect daily from day 7 so flower does not over-dry below 10% moisture.",
    "track": "environment",
    "phase": "drying",
    "phaseWeek": 1,
    "isSpan": true,
    "spanEndWeek": 2,
    "envTargets": {
      "tempDay": "60",
      "tempNight": "60",
      "humidity": "60",
      "co2": "400",
      "vpd": "0.7-0.8",
      "light": "0/24",
      "ppfd": "0"
    },
    "taskCategory": "environmental"
  },
  {
    "name": "Light veg feed (1.6–2.0 EC)",
    "description": "Sativas are typically lighter feeders than indicas — cap veg feed at 2.0 EC, pH 5.8–6.0, watching leaf tips for burn.",
    "track": "feeding",
    "phase": "vegetative",
    "phaseWeek": 1,
    "taskCategory": "cultivation",
    "estHandsOnHours": 0.75,
    "requiresSupplies": [
      "Veg Base A/B",
      "Cal-Mag"
    ],
    "recurrence": {
      "everyWeeks": 1
    }
  },
  {
    "name": "Stretch feed (generative drybacks)",
    "description": "2.2–2.5 EC bloom base with 30–35% drybacks during W1–W4 to rein in vertical stretch.",
    "track": "feeding",
    "phase": "flowering",
    "phaseWeek": 1,
    "taskCategory": "cultivation",
    "estHandsOnHours": 0.75,
    "requiresSupplies": [
      "Bloom Base A/B",
      "pH Down"
    ],
    "recurrence": {
      "everyWeeks": 1
    }
  },
  {
    "name": "Mid-flower N reduction & PK boost",
    "description": "Pull nitrogen down starting W5 while maintaining 2.2–2.4 EC with PK and magnesium to prevent dark clawing and foxtailing.",
    "track": "feeding",
    "phase": "flowering",
    "phaseWeek": 5,
    "taskCategory": "cultivation",
    "estHandsOnHours": 0.75,
    "requiresSupplies": [
      "Bloom Base A/B",
      "PK Booster",
      "Epsom Salt / Mg"
    ]
  },
  {
    "name": "Extended taper & 10-day flush",
    "description": "Drop EC to 1.2 in W10 and plain pH 6.0 water in W11 to help long-flowering lines senesce evenly.",
    "track": "feeding",
    "phase": "flowering",
    "phaseWeek": 10,
    "taskCategory": "cultivation",
    "estHandsOnHours": 0.5,
    "requiresSupplies": [
      "pH Down"
    ]
  },
  {
    "name": "Early top & LST spread",
    "description": "Top at 4th node in week 1 of veg and tie primary branches outward horizontally before height gets away.",
    "track": "training",
    "phase": "vegetative",
    "phaseWeek": 1,
    "phaseDay": 6,
    "taskCategory": "cultivation",
    "estHandsOnHours": 2.5,
    "requiresSupplies": [
      "Soft Plant Ties",
      "Sanitized Pruning Shears"
    ]
  },
  {
    "name": "1st SCROG net & horizontal weave",
    "description": "Install first trellis 10–12\" above pots at flip; tuck all rising shoots horizontally for the first 14 days of flower.",
    "track": "training",
    "phase": "flowering",
    "phaseWeek": 1,
    "phaseDay": 3,
    "taskCategory": "cultivation",
    "estHandsOnHours": 3,
    "requiresSupplies": [
      "Trellis Netting",
      "Zip Ties"
    ]
  },
  {
    "name": "2nd SCROG net & supercrop tall tops",
    "description": "Install second net 16\" above the first; gently pinch/bend runaway tops that threaten fixture clearance (< 18\" from LEDs).",
    "track": "training",
    "phase": "flowering",
    "phaseWeek": 3,
    "phaseDay": 18,
    "taskCategory": "cultivation",
    "estHandsOnHours": 3,
    "requiresSupplies": [
      "Trellis Netting"
    ],
    "isCritical": true
  },
  {
    "name": "Day 25 lollipop & canopy thin",
    "description": "Strip below the first net once stretch slows and thin overlapping interior leaves (lighter defol than indicas since sativa leaves are narrower).",
    "track": "training",
    "phase": "flowering",
    "phaseWeek": 4,
    "phaseDay": 25,
    "taskCategory": "cultivation",
    "estHandsOnHours": 3.5,
    "requiresSupplies": [
      "Pruning Shears",
      "Green Waste Bins"
    ]
  },
  {
    "name": "Mid-flower cola staking / tie-up",
    "description": "Support heavy leaning spears with yo-yos or twine tied to overhead frames before branches flop across aisles.",
    "track": "training",
    "phase": "flowering",
    "phaseWeek": 7,
    "phaseDay": 47,
    "taskCategory": "cultivation",
    "estHandsOnHours": 2,
    "requiresSupplies": [
      "Plant Yo-Yos",
      "Trellis Twine"
    ]
  },
  {
    "name": "Weekly IPM scout & spray rotation",
    "description": "Long cycles give spider mites and thrips extra generations — keep strict weekly scouting and foliar rotation through veg.",
    "track": "ipm",
    "phase": "vegetative",
    "phaseWeek": 1,
    "taskCategory": "ipm",
    "estHandsOnHours": 1.5,
    "requiresSupplies": [
      "60x Loupe",
      "OMRI Foliar Spray"
    ],
    "recurrence": {
      "everyWeeks": 1
    }
  },
  {
    "name": "Preventive spray & beneficial release",
    "description": "Complete final microbial foliar at W2; hang slow-release Amblyseius swirskii and californicus sachets at W3 to protect the long 11-week window.",
    "track": "ipm",
    "phase": "flowering",
    "phaseWeek": 2,
    "taskCategory": "ipm",
    "estHandsOnHours": 1.5,
    "requiresSupplies": [
      "Bio-Fungicide",
      "Swirskii / Californicus Sachets"
    ],
    "isCritical": true
  },
  {
    "name": "No-spray zone (bio-control & scouting)",
    "description": "Zero foliar sprays W4–W11. Refresh beneficial predator sachets at W6 if pressure is observed; log any pests in Plant Map.",
    "track": "ipm",
    "phase": "flowering",
    "phaseWeek": 4,
    "isSpan": true,
    "spanEndWeek": 11,
    "taskCategory": "ipm",
    "isCritical": true
  },
  {
    "name": "Clone cut & nursery batch log",
    "description": "Cut uniform clones from clean sativa mothers and log Metrc immature batch.",
    "track": "milestone",
    "phase": "nursery",
    "phaseWeek": 1,
    "phaseDay": 1,
    "taskCategory": "compliance",
    "estHandsOnHours": 2,
    "isCritical": true
  },
  {
    "name": "Veg transplant & Metrc tags",
    "description": "Transplant rooted clones and attach Metrc plant tags.",
    "track": "milestone",
    "phase": "vegetative",
    "phaseWeek": 1,
    "phaseDay": 1,
    "taskCategory": "compliance",
    "estHandsOnHours": 2.5,
    "requiresSupplies": [
      "Metrc Plant Tags"
    ],
    "isCritical": true
  },
  {
    "name": "Flip to 12/12 (short-veg flip)",
    "description": "Flip at 12–16\" plant height so final canopy stays safely below fixtures after 2.5x stretch.",
    "track": "milestone",
    "phase": "flowering",
    "phaseWeek": 1,
    "phaseDay": 1,
    "taskCategory": "cultivation",
    "estHandsOnHours": 2.5,
    "isCritical": true
  },
  {
    "name": "Trichome maturity checks (W10)",
    "description": "Check calyxes (not sugar leaves) under 60x scope; sativas often finish best at 90% cloudy / 5–10% amber.",
    "track": "milestone",
    "phase": "flowering",
    "phaseWeek": 10,
    "phaseDay": 68,
    "taskCategory": "qc_testing",
    "estHandsOnHours": 1,
    "requiresSupplies": [
      "60x Loupe"
    ]
  },
  {
    "name": "Day 77 chop & Metrc wet weight",
    "description": "Harvest, weigh per Metrc plant tag, and hang in 60/60 dry room.",
    "track": "milestone",
    "phase": "flowering",
    "phaseWeek": 11,
    "phaseDay": 77,
    "taskCategory": "harvest",
    "estHandsOnHours": 6,
    "isCritical": true
  },
  {
    "name": "Dry check & buck to cure bins",
    "description": "Check moisture early (day 8–10 for airy sativa structure); buck at 0.55–0.62 aW and record Metrc dry weight.",
    "track": "milestone",
    "phase": "drying",
    "phaseWeek": 2,
    "phaseDay": 10,
    "taskCategory": "harvest",
    "estHandsOnHours": 4,
    "requiresSupplies": [
      "Moisture / aW Meter",
      "Cure Bins"
    ],
    "isCritical": true
  }
]'::jsonb
);

-- 4. Fresh Frozen: 9-Week Solventless / Wash-Ready Run
PERFORM _seed_cultivation_sop(c.id,
    'Fresh Frozen: 9-Week Solventless / Wash-Ready Run',
    'Cultivation protocol engineered for whole-plant fresh frozen (WPFF) live rosin and ice-water hash. Zero oil or sulfur sprays after veg, cool terpene-preserving finish, test-wash jar check in week 8, and direct cold-chain blast freezing at chop (no dry phase).',
    '{"nursery":2,"vegetative":4,"flowering":9,"drying":0}'::jsonb,
    '[
  {
    "name": "Rooting dome climate",
    "description": "Standard clean propagation climate for high-yielding washer cultivars.",
    "track": "environment",
    "phase": "nursery",
    "phaseWeek": 1,
    "isSpan": true,
    "spanEndWeek": 2,
    "envTargets": {
      "tempDay": "78",
      "tempNight": "74",
      "humidity": "85→70",
      "co2": "600",
      "vpd": "0.5-0.8",
      "light": "18/6",
      "ppfd": "150"
    },
    "taskCategory": "environmental"
  },
  {
    "name": "Vigorous veg climate",
    "description": "Build strong branching and root mass to support heavy resin production.",
    "track": "environment",
    "phase": "vegetative",
    "phaseWeek": 1,
    "isSpan": true,
    "spanEndWeek": 4,
    "envTargets": {
      "tempDay": "80",
      "tempNight": "74",
      "humidity": "65",
      "co2": "1000",
      "vpd": "0.9-1.1",
      "light": "18/6",
      "ppfd": "550"
    },
    "taskCategory": "environmental"
  },
  {
    "name": "Early-to-mid flower climate",
    "description": "Strong PPFD and steady VPD to drive glandular trichome density across both bracts and upper sugar leaves.",
    "track": "environment",
    "phase": "flowering",
    "phaseWeek": 1,
    "isSpan": true,
    "spanEndWeek": 5,
    "envTargets": {
      "tempDay": "78",
      "tempNight": "70",
      "humidity": "52",
      "co2": "1200",
      "vpd": "1.2-1.3",
      "light": "12/12",
      "ppfd": "950"
    },
    "taskCategory": "environmental"
  },
  {
    "name": "Terpene-lock cool finish (W6–W9)",
    "description": "Drop canopy temp early (72°F day / 62°F night) to protect fragile monoterpenes (limonene, myrcene, pinene) and maximize cold-water trichome head release.",
    "track": "environment",
    "phase": "flowering",
    "phaseWeek": 6,
    "isSpan": true,
    "spanEndWeek": 9,
    "envTargets": {
      "tempDay": "72",
      "tempNight": "62",
      "humidity": "45",
      "co2": "600",
      "vpd": "1.3-1.4",
      "light": "12/12",
      "ppfd": "800"
    },
    "taskCategory": "environmental"
  },
  {
    "name": "Veg fertigation + sulfur/Mg baseline",
    "description": "2.0–2.4 EC balanced veg feed; ensure adequate magnesium and sulfur (key building blocks for terpene synthases).",
    "track": "feeding",
    "phase": "vegetative",
    "phaseWeek": 1,
    "taskCategory": "cultivation",
    "estHandsOnHours": 0.75,
    "requiresSupplies": [
      "Veg Base A/B",
      "Cal-Mag",
      "Epsom Salt / Mg"
    ],
    "recurrence": {
      "everyWeeks": 1
    }
  },
  {
    "name": "Bloom feed (resin-focused)",
    "description": "2.5–2.8 EC bloom base with sulfur-bearing potassium sulfate (PK) in mid-flower to support essential oil synthesis.",
    "track": "feeding",
    "phase": "flowering",
    "phaseWeek": 1,
    "taskCategory": "cultivation",
    "estHandsOnHours": 0.75,
    "requiresSupplies": [
      "Bloom Base A/B",
      "PK Booster"
    ],
    "recurrence": {
      "everyWeeks": 1
    }
  },
  {
    "name": "Clean finish & pre-chop irrigation",
    "description": "Taper EC in W8 and run clean pH 6.0 water in W9. Keep plants hydrated (turgid) on chop morning so trichome stalks snap cleanly in ice water.",
    "track": "feeding",
    "phase": "flowering",
    "phaseWeek": 8,
    "taskCategory": "cultivation",
    "estHandsOnHours": 0.5,
    "requiresSupplies": [
      "pH Down"
    ]
  },
  {
    "name": "Top & build open washer canopy",
    "description": "Top in W2 of veg for medium, uniform colas — oversized tight colas wash poorly in the center and increase contamination risk.",
    "track": "training",
    "phase": "vegetative",
    "phaseWeek": 2,
    "phaseDay": 11,
    "taskCategory": "cultivation",
    "estHandsOnHours": 2,
    "requiresSupplies": [
      "Sanitized Pruning Shears"
    ]
  },
  {
    "name": "Day 21 strip & airflow defol",
    "description": "Aggressive lollipop below the trellis so every harvested branch carries mature, light-exposed resin glands rather than underdeveloped lowers.",
    "track": "training",
    "phase": "flowering",
    "phaseWeek": 3,
    "phaseDay": 21,
    "taskCategory": "cultivation",
    "estHandsOnHours": 4,
    "requiresSupplies": [
      "Pruning Shears",
      "Green Waste Bins"
    ],
    "isCritical": true
  },
  {
    "name": "Gentle Day 42 fan-leaf pull",
    "description": "Remove only large, resinless water leaves without brushing or bruising trichome-coated colas.",
    "track": "training",
    "phase": "flowering",
    "phaseWeek": 6,
    "phaseDay": 42,
    "taskCategory": "cultivation",
    "estHandsOnHours": 2,
    "requiresSupplies": [
      "Pruning Shears"
    ]
  },
  {
    "name": "Veg IPM rotation (zero residue at flip)",
    "description": "Complete all oil/soap/sulfur sprays strictly in veg so zero residues ever contact trichome heads or concentrate during extraction (concentrates magnify residues 5–20x).",
    "track": "ipm",
    "phase": "vegetative",
    "phaseWeek": 1,
    "taskCategory": "ipm",
    "estHandsOnHours": 1.5,
    "requiresSupplies": [
      "60x Loupe",
      "OMRI Foliar Spray"
    ],
    "recurrence": {
      "everyWeeks": 1
    }
  },
  {
    "name": "Strict zero-spray flower (bio-only)",
    "description": "NO foliar sprays of any kind during flower — use only beneficial insect sachets (persimilis, swirskii, nematodes) and weekly scouting so wash water stays spotless and COA passes pesticide limits.",
    "track": "ipm",
    "phase": "flowering",
    "phaseWeek": 1,
    "isSpan": true,
    "spanEndWeek": 9,
    "taskCategory": "ipm",
    "requiresSupplies": [
      "Predatory Mite Sachets",
      "60x Loupe"
    ],
    "isCritical": true
  },
  {
    "name": "Cut verified washer clones",
    "description": "Take cuttings from tested high-wash-yield mother stock (> 4% FF to bubble hash) and log Metrc immature batch.",
    "track": "milestone",
    "phase": "nursery",
    "phaseWeek": 1,
    "phaseDay": 1,
    "taskCategory": "compliance",
    "estHandsOnHours": 2,
    "isCritical": true
  },
  {
    "name": "Transplant to veg & apply Metrc tags",
    "description": "Transplant rooted clones and attach Metrc plant tags.",
    "track": "milestone",
    "phase": "vegetative",
    "phaseWeek": 1,
    "phaseDay": 1,
    "taskCategory": "compliance",
    "estHandsOnHours": 2.5,
    "requiresSupplies": [
      "Metrc Plant Tags"
    ],
    "isCritical": true
  },
  {
    "name": "Flip to 12/12 (final spray cutoff)",
    "description": "Verify zero foliar sprays remain on schedule, release beneficial sachets, and switch room to 12/12.",
    "track": "milestone",
    "phase": "flowering",
    "phaseWeek": 1,
    "phaseDay": 1,
    "taskCategory": "compliance",
    "estHandsOnHours": 2.5,
    "isCritical": true
  },
  {
    "name": "Test-wash jar check & trichome audit",
    "description": "Pull 10–20g sample buds for a mason-jar ice-water shake test and check 60x head maturity (look for sandy, ripe, easily detaching 73–120u heads).",
    "track": "milestone",
    "phase": "flowering",
    "phaseWeek": 8,
    "phaseDay": 54,
    "taskCategory": "qc_testing",
    "estHandsOnHours": 1,
    "requiresSupplies": [
      "Mason Jar",
      "Ice Water",
      "60x Loupe"
    ],
    "isCritical": true
  },
  {
    "name": "Live chop, wet-buck & blast freeze (-20°F)",
    "description": "Harvest at lights-on (peak terpene levels), remove big fan leaves without touching buds, buck into labeled turkey/freezer bags (2–4 lb each), weigh in Harvest Day cockpit, and transfer to -20°F freezer within 30 minutes.",
    "track": "milestone",
    "phase": "flowering",
    "phaseWeek": 9,
    "phaseDay": 61,
    "taskCategory": "harvest",
    "estHandsOnHours": 6,
    "requiresSupplies": [
      "Food-Grade Freezer Bags",
      "Cold-Chain Labels",
      "Calibrated Scale"
    ],
    "isCritical": true
  }
]'::jsonb
);

-- 5. Living Soil: 9-Week Organic No-Till Bed Cycle
PERFORM _seed_cultivation_sop(c.id,
    'Living Soil: 9-Week Organic No-Till Bed Cycle',
    'Regenerative organic cultivation in raised living-soil beds using dry top-dresses, aerated compost teas, cover crops, moisture tensiometers, and 100% biological IPM — zero synthetic mineral salts.',
    '{"nursery":2,"vegetative":4,"flowering":9,"drying":3}'::jsonb,
    '[
  {
    "name": "Organic plug rooting climate",
    "description": "Gentle humidity dome climate using peat/coco organic plugs and aloe/kelp rooting dip.",
    "track": "environment",
    "phase": "nursery",
    "phaseWeek": 1,
    "isSpan": true,
    "spanEndWeek": 2,
    "envTargets": {
      "tempDay": "77",
      "tempNight": "73",
      "humidity": "85→70",
      "co2": "500",
      "vpd": "0.5-0.8",
      "light": "18/6",
      "ppfd": "150"
    },
    "taskCategory": "environmental"
  },
  {
    "name": "Living-soil veg climate",
    "description": "Warm, biologically active canopy and soil temp (70–74°F soil) to drive microbial nutrient cycling.",
    "track": "environment",
    "phase": "vegetative",
    "phaseWeek": 1,
    "isSpan": true,
    "spanEndWeek": 4,
    "envTargets": {
      "tempDay": "80",
      "tempNight": "72",
      "humidity": "65",
      "co2": "800",
      "vpd": "0.9-1.1",
      "light": "18/6",
      "ppfd": "500"
    },
    "taskCategory": "environmental"
  },
  {
    "name": "Early-to-mid organic flower",
    "description": "Balance canopy transpiration with raised-bed evaporation; keep soil moisture steady at 80–120 mbar on tensiometers.",
    "track": "environment",
    "phase": "flowering",
    "phaseWeek": 1,
    "isSpan": true,
    "spanEndWeek": 6,
    "envTargets": {
      "tempDay": "78",
      "tempNight": "69",
      "humidity": "52",
      "co2": "900",
      "vpd": "1.1-1.3",
      "light": "12/12",
      "ppfd": "850"
    },
    "taskCategory": "environmental"
  },
  {
    "name": "Late-flower natural fade",
    "description": "Cooler temperatures and 45% RH as soil biology tapers nitrogen availability naturally.",
    "track": "environment",
    "phase": "flowering",
    "phaseWeek": 7,
    "isSpan": true,
    "spanEndWeek": 9,
    "envTargets": {
      "tempDay": "73",
      "tempNight": "64",
      "humidity": "45",
      "co2": "500",
      "vpd": "1.3-1.4",
      "light": "12/12",
      "ppfd": "750"
    },
    "taskCategory": "environmental"
  },
  {
    "name": "60/60 dry & extended cure",
    "description": "12–14 day hang dry at 60°F / 60% RH followed by a 7–10 day bin/jar cure at 60°F / 58–62% RH to showcase living-soil terpene depth.",
    "track": "environment",
    "phase": "drying",
    "phaseWeek": 1,
    "isSpan": true,
    "spanEndWeek": 3,
    "envTargets": {
      "tempDay": "60",
      "tempNight": "60",
      "humidity": "60",
      "co2": "400",
      "vpd": "0.7-0.8",
      "light": "0/24",
      "ppfd": "0"
    },
    "taskCategory": "environmental"
  },
  {
    "name": "Bed re-amend & cover crop chop-and-drop",
    "description": "Based on soil lab test, top-dress worm castings, craft blend (neem, kelp, crustacean meal, basalt, gypsum) and crimp crimson clover mulch.",
    "track": "feeding",
    "phase": "vegetative",
    "phaseWeek": 1,
    "taskCategory": "cultivation",
    "estHandsOnHours": 3,
    "requiresSupplies": [
      "Worm Castings",
      "Organic Dry Amendments",
      "Straw Mulch"
    ],
    "isCritical": true
  },
  {
    "name": "Aerated compost tea & aloe/kelp drench",
    "description": "Brew 24h aerated worm-casting + compost tea with unsulfured molasses and apply as root drench every 2 weeks; keep Blumat/drip irrigation at 90–110 mbar.",
    "track": "feeding",
    "phase": "vegetative",
    "phaseWeek": 2,
    "taskCategory": "cultivation",
    "estHandsOnHours": 1.5,
    "requiresSupplies": [
      "Compost Tea Brewer",
      "Worm Castings",
      "Kelp Meal",
      "Aloe Powder"
    ],
    "recurrence": {
      "everyWeeks": 2
    }
  },
  {
    "name": "Bloom transition top-dress",
    "description": "Top-dress phosphorus/potassium-rich organic inputs (fish bone meal, langbeinite, malted barley, castings) and water in with humic/fulvic acid.",
    "track": "feeding",
    "phase": "flowering",
    "phaseWeek": 1,
    "taskCategory": "cultivation",
    "estHandsOnHours": 2.5,
    "requiresSupplies": [
      "Fish Bone Meal",
      "Langbeinite",
      "Malted Barley",
      "Worm Castings"
    ]
  },
  {
    "name": "Mid-flower microbial & K boost drench",
    "description": "Apply coconut water / fermented fruit extract / potassium-rich tea at W4 and W6 to support flower density without disturbing soil biology.",
    "track": "feeding",
    "phase": "flowering",
    "phaseWeek": 4,
    "taskCategory": "cultivation",
    "estHandsOnHours": 1.5,
    "requiresSupplies": [
      "Organic Bloom Tea Inputs",
      "Unsulfured Molasses"
    ],
    "recurrence": {
      "everyWeeks": 2
    }
  },
  {
    "name": "Dechlorinated water only (natural fade)",
    "description": "No salt flush needed in living soil — run clean dechlorinated water only for W7–W9 while maintaining 100–120 mbar moisture so microbes stay alive for next cycle.",
    "track": "feeding",
    "phase": "flowering",
    "phaseWeek": 7,
    "taskCategory": "cultivation",
    "estHandsOnHours": 0.5
  },
  {
    "name": "Top & shape bed canopy",
    "description": "Top above 5th node to create even lateral spread across the raised bed footprint.",
    "track": "training",
    "phase": "vegetative",
    "phaseWeek": 2,
    "phaseDay": 12,
    "taskCategory": "cultivation",
    "estHandsOnHours": 2,
    "requiresSupplies": [
      "Sanitized Pruning Shears"
    ]
  },
  {
    "name": "Day 21 lollipop & mulch return",
    "description": "Clean lower 1/3 of stems; only return healthy, pest-free leaves to mulch layer (bag and remove anything showing spots/pests).",
    "track": "training",
    "phase": "flowering",
    "phaseWeek": 3,
    "phaseDay": 21,
    "taskCategory": "cultivation",
    "estHandsOnHours": 3.5,
    "requiresSupplies": [
      "Pruning Shears",
      "Green Waste Bins"
    ]
  },
  {
    "name": "Day 42 selective leaf tuck / pull",
    "description": "Light defoliation to keep airflow moving above humid living-soil mulch beds.",
    "track": "training",
    "phase": "flowering",
    "phaseWeek": 6,
    "phaseDay": 42,
    "taskCategory": "cultivation",
    "estHandsOnHours": 2.5,
    "requiresSupplies": [
      "Pruning Shears"
    ]
  },
  {
    "name": "Soil-dwelling predators & nematodes",
    "description": "Inoculate beds with Steinernema feltiae nematodes, Stratiolaelaps scimitus (Hypoaspis miles), and rove beetles (Dalotia coriaria) to suppress fungus gnats and thrips pupae.",
    "track": "ipm",
    "phase": "vegetative",
    "phaseWeek": 1,
    "taskCategory": "ipm",
    "estHandsOnHours": 1.5,
    "requiresSupplies": [
      "Beneficial Nematodes",
      "Hypoaspis Miles",
      "Rove Beetles"
    ],
    "isCritical": true
  },
  {
    "name": "Weekly organic scout & botanical spray",
    "description": "Inspect leaves and mulch layer; apply gentle OMRI soap/essential-oil spray only if needed in veg (avoid soil drenching that harms beneficials).",
    "track": "ipm",
    "phase": "vegetative",
    "phaseWeek": 2,
    "taskCategory": "ipm",
    "estHandsOnHours": 1,
    "requiresSupplies": [
      "60x Loupe",
      "OMRI Foliar Spray"
    ],
    "recurrence": {
      "everyWeeks": 1
    }
  },
  {
    "name": "Canopy beneficial sachets",
    "description": "Hang Amblyseius cucumeris/swirskii and Phytoseiulus persimilis sachets across trellis before flower stacking.",
    "track": "ipm",
    "phase": "flowering",
    "phaseWeek": 2,
    "taskCategory": "ipm",
    "estHandsOnHours": 1,
    "requiresSupplies": [
      "Predatory Mite Sachets"
    ]
  },
  {
    "name": "No-spray zone (100% biological)",
    "description": "Zero foliar sprays W4–W9. Continue weekly scouting and yellow/blue trap checks.",
    "track": "ipm",
    "phase": "flowering",
    "phaseWeek": 4,
    "isSpan": true,
    "spanEndWeek": 9,
    "taskCategory": "ipm",
    "isCritical": true
  },
  {
    "name": "Cut organic clones & batch log",
    "description": "Root cuttings in organic plugs with aloe/willow/IBA gel; record Metrc immature batch.",
    "track": "milestone",
    "phase": "nursery",
    "phaseWeek": 1,
    "phaseDay": 1,
    "taskCategory": "compliance",
    "estHandsOnHours": 2,
    "isCritical": true
  },
  {
    "name": "Transplant into beds with mycorrhizae",
    "description": "Dust root balls with endomycorrhizal inoculant at transplant into living beds; apply Metrc tags and seed cover crop.",
    "track": "milestone",
    "phase": "vegetative",
    "phaseWeek": 1,
    "phaseDay": 2,
    "taskCategory": "compliance",
    "estHandsOnHours": 3,
    "requiresSupplies": [
      "Mycorrhizal Inoculant",
      "Metrc Plant Tags",
      "Cover Crop Seed"
    ],
    "isCritical": true
  },
  {
    "name": "Flip to 12/12 & calibrate tensiometers",
    "description": "Verify Blumat/tensiometer moisture readings across all beds and switch room to 12/12.",
    "track": "milestone",
    "phase": "flowering",
    "phaseWeek": 1,
    "phaseDay": 1,
    "taskCategory": "cultivation",
    "estHandsOnHours": 2,
    "isCritical": true
  },
  {
    "name": "Harvest chop & leave roots in bed",
    "description": "Cut stems at soil line (leave root systems in place to decompose as microbial channels), weigh per Metrc tag, and hang whole plants.",
    "track": "milestone",
    "phase": "flowering",
    "phaseWeek": 9,
    "phaseDay": 63,
    "taskCategory": "harvest",
    "estHandsOnHours": 5.5,
    "isCritical": true
  },
  {
    "name": "Buck to cure bins & pull soil sample",
    "description": "Buck dry flower at 0.58–0.62 aW for week-3 cure burps; submit post-harvest soil sample to lab to calculate next cycle top-dress.",
    "track": "milestone",
    "phase": "drying",
    "phaseWeek": 2,
    "phaseDay": 14,
    "taskCategory": "harvest",
    "estHandsOnHours": 4,
    "requiresSupplies": [
      "Moisture / aW Meter",
      "Cure Bins",
      "Soil Sample Bags"
    ],
    "isCritical": true
  },
  {
    "name": "Cure sign-off & release to trim",
    "description": "Complete final burp/hygrometer check (stable 58–60% RH in sealed bins) and release batch to trim/packaging.",
    "track": "milestone",
    "phase": "drying",
    "phaseWeek": 3,
    "phaseDay": 21,
    "taskCategory": "qc_testing",
    "estHandsOnHours": 1.5
  }
]'::jsonb
);

-- 6. Greenhouse: 9-Week Light-Dep Supplemental
PERFORM _seed_cultivation_sop(c.id,
    'Greenhouse: 9-Week Light-Dep Supplemental',
    'Mixed-light / blackout-tarp greenhouse protocol combining natural sunlight with supplemental LEDs. Addresses UV hardening, sunset tarp-close humidity spikes, caterpillar/outdoor pest pressure, and structural wind/cola support.',
    '{"nursery":2,"vegetative":3,"flowering":9,"drying":2}'::jsonb,
    '[
  {
    "name": "Indoor nursery rooting",
    "description": "Root cuttings in climate-controlled nursery before exposing to greenhouse UV and diurnal temperature swings.",
    "track": "environment",
    "phase": "nursery",
    "phaseWeek": 1,
    "isSpan": true,
    "spanEndWeek": 2,
    "envTargets": {
      "tempDay": "78",
      "tempNight": "74",
      "humidity": "85→70",
      "co2": "500",
      "vpd": "0.6-0.8",
      "light": "18/6",
      "ppfd": "180"
    },
    "taskCategory": "environmental"
  },
  {
    "name": "Greenhouse veg & UV hardening",
    "description": "Use 30–40% shade cloth days 1–5 to harden off clones, then open to full solar DLI (25–35 mol/m²/day) + supplemental LEDs to hold 18h daylength.",
    "track": "environment",
    "phase": "vegetative",
    "phaseWeek": 1,
    "isSpan": true,
    "spanEndWeek": 3,
    "envTargets": {
      "tempDay": "82",
      "tempNight": "68",
      "humidity": "62",
      "co2": "450",
      "vpd": "1.0-1.2",
      "light": "18/6",
      "ppfd": "650"
    },
    "taskCategory": "environmental"
  },
  {
    "name": "Light-dep stretch (tarp-close dehu)",
    "description": "Pull blackout tarps for strict 12h dark cycle. Run exhaust/dehumidifiers aggressively 1 hour before and after tarp close to crush the sunset dew-point spike.",
    "track": "environment",
    "phase": "flowering",
    "phaseWeek": 1,
    "isSpan": true,
    "spanEndWeek": 4,
    "envTargets": {
      "tempDay": "82",
      "tempNight": "66",
      "humidity": "55",
      "co2": "450",
      "vpd": "1.2-1.4",
      "light": "12/12",
      "ppfd": "950"
    },
    "taskCategory": "environmental"
  },
  {
    "name": "Mid-to-late dep flower (mold guard)",
    "description": "Maintain maximum HAF fan airflow inside closed blackout bays; inspect tarps weekly for pinholes/light leaks that can cause hermaphroditism.",
    "track": "environment",
    "phase": "flowering",
    "phaseWeek": 5,
    "isSpan": true,
    "spanEndWeek": 9,
    "envTargets": {
      "tempDay": "78",
      "tempNight": "64",
      "humidity": "48",
      "co2": "450",
      "vpd": "1.3-1.5",
      "light": "12/12",
      "ppfd": "900"
    },
    "taskCategory": "environmental"
  },
  {
    "name": "Climate-controlled indoor dry",
    "description": "Always dry greenhouse crops in a dedicated indoor 60/60 climate room — never in fluctuating greenhouse bays.",
    "track": "environment",
    "phase": "drying",
    "phaseWeek": 1,
    "isSpan": true,
    "spanEndWeek": 2,
    "envTargets": {
      "tempDay": "60",
      "tempNight": "60",
      "humidity": "60",
      "co2": "400",
      "vpd": "0.7-0.8",
      "light": "0/24",
      "ppfd": "0"
    },
    "taskCategory": "environmental"
  },
  {
    "name": "Solar-adjusted veg fertigation",
    "description": "Feed 1.8–2.2 EC, pH 5.8–6.0. Scale irrigation shot count automatically with solar radiation (more shots on clear 85°F days, fewer on overcast days).",
    "track": "feeding",
    "phase": "vegetative",
    "phaseWeek": 1,
    "taskCategory": "cultivation",
    "estHandsOnHours": 1,
    "requiresSupplies": [
      "Veg Base A/B",
      "Cal-Mag",
      "Silica Supplement"
    ],
    "recurrence": {
      "everyWeeks": 1
    }
  },
  {
    "name": "Bloom fertigation (high transpiration)",
    "description": "Feed 2.2–2.6 EC (slightly lower EC than sealed CO2 rooms because high solar transpiration pulls more water volume through roots).",
    "track": "feeding",
    "phase": "flowering",
    "phaseWeek": 1,
    "taskCategory": "cultivation",
    "estHandsOnHours": 1,
    "requiresSupplies": [
      "Bloom Base A/B",
      "Cal-Mag",
      "pH Down"
    ],
    "recurrence": {
      "everyWeeks": 1
    }
  },
  {
    "name": "Mid-flower PK supplement",
    "description": "Add PK booster W4–W6 while checking runoff EC weekly so hot sunny weeks do not salt-stack media.",
    "track": "feeding",
    "phase": "flowering",
    "phaseWeek": 4,
    "taskCategory": "cultivation",
    "estHandsOnHours": 1,
    "requiresSupplies": [
      "PK Booster"
    ]
  },
  {
    "name": "Pre-harvest flush",
    "description": "Run clean pH 6.0 water for the final 7–10 days before chop.",
    "track": "feeding",
    "phase": "flowering",
    "phaseWeek": 8,
    "taskCategory": "cultivation",
    "estHandsOnHours": 0.75,
    "requiresSupplies": [
      "pH Down"
    ]
  },
  {
    "name": "Top & heavy-duty staking/trellis",
    "description": "Top in W2 of veg and install rigid steel posts + heavy Hortonova netting to support larger solar-grown branches.",
    "track": "training",
    "phase": "vegetative",
    "phaseWeek": 2,
    "phaseDay": 10,
    "taskCategory": "cultivation",
    "estHandsOnHours": 3,
    "requiresSupplies": [
      "Trellis Netting",
      "Bamboo / Steel Stakes"
    ]
  },
  {
    "name": "Day 21 greenhouse lollipop & thin",
    "description": "Clear lower 1/3 of plants and thin dense interior pockets — critical in greenhouses where tarp-close humidity spikes hit hardest.",
    "track": "training",
    "phase": "flowering",
    "phaseWeek": 3,
    "phaseDay": 21,
    "taskCategory": "cultivation",
    "estHandsOnHours": 4,
    "requiresSupplies": [
      "Pruning Shears",
      "Green Waste Bins"
    ],
    "isCritical": true
  },
  {
    "name": "2nd trellis tie-in & shade audit",
    "description": "Secure heavy upper colas into second net layer and prune any dead/yellowed leaves that invite Botrytis.",
    "track": "training",
    "phase": "flowering",
    "phaseWeek": 5,
    "phaseDay": 33,
    "taskCategory": "cultivation",
    "estHandsOnHours": 2.5,
    "requiresSupplies": [
      "Trellis Netting",
      "Plant Ties"
    ]
  },
  {
    "name": "Greenhouse perimeter & veg IPM spray",
    "description": "Scout for outdoor migrants (aphids, thrips, russet mites, moths). Rotate OMRI oil/soap + Bt (Bacillus thuringiensis) and check intake screens.",
    "track": "ipm",
    "phase": "vegetative",
    "phaseWeek": 1,
    "taskCategory": "ipm",
    "estHandsOnHours": 2,
    "requiresSupplies": [
      "Bt Caterpillar Control",
      "OMRI Foliar Spray",
      "60x Loupe"
    ],
    "recurrence": {
      "everyWeeks": 1
    }
  },
  {
    "name": "Pre-bud Bt & biological fungicide",
    "description": "Final Bt + bio-fungicide spray before buds close up, followed by predatory mite & lacewing release.",
    "track": "ipm",
    "phase": "flowering",
    "phaseWeek": 2,
    "taskCategory": "ipm",
    "estHandsOnHours": 2,
    "requiresSupplies": [
      "Bt Caterpillar Control",
      "Bio-Fungicide",
      "Beneficial Insects"
    ],
    "isCritical": true
  },
  {
    "name": "No-spray zone (moth/rot scouting)",
    "description": "Zero foliar sprays W4–W9. Inspect buds weekly for caterpillar frass, russet mite bronzing, and Botrytis; log hotspots immediately in Plant Map.",
    "track": "ipm",
    "phase": "flowering",
    "phaseWeek": 4,
    "isSpan": true,
    "spanEndWeek": 9,
    "taskCategory": "ipm",
    "isCritical": true
  },
  {
    "name": "Nursery clone batch creation",
    "description": "Cut clones indoors and log immature batch in Metrc.",
    "track": "milestone",
    "phase": "nursery",
    "phaseWeek": 1,
    "phaseDay": 1,
    "taskCategory": "compliance",
    "estHandsOnHours": 2,
    "isCritical": true
  },
  {
    "name": "Move to greenhouse & UV harden-off",
    "description": "Transplant into greenhouse beds/pots under shade cloth, attach Metrc tags, and inspect insect screening on vents.",
    "track": "milestone",
    "phase": "vegetative",
    "phaseWeek": 1,
    "phaseDay": 1,
    "taskCategory": "compliance",
    "estHandsOnHours": 3.5,
    "requiresSupplies": [
      "Metrc Plant Tags",
      "Shade Cloth"
    ],
    "isCritical": true
  },
  {
    "name": "Begin blackout tarp pull (12/12 dep)",
    "description": "Test automated/manual blackout curtains for 100% light-tight seal and start daily 12/12 pull schedule.",
    "track": "milestone",
    "phase": "flowering",
    "phaseWeek": 1,
    "phaseDay": 1,
    "taskCategory": "cultivation",
    "estHandsOnHours": 2,
    "isCritical": true
  },
  {
    "name": "Harvest chop & indoor dry transfer",
    "description": "Harvest early morning before greenhouse heat builds; inspect for outdoor debris/caterpillar damage, weigh per Metrc tag, and hang in indoor dry room.",
    "track": "milestone",
    "phase": "flowering",
    "phaseWeek": 9,
    "phaseDay": 63,
    "taskCategory": "harvest",
    "estHandsOnHours": 6,
    "isCritical": true
  },
  {
    "name": "Dry gate (aW) & buck to cure bins",
    "description": "Verify 0.55–0.62 aW, buck into cure bins, record dry weight in Metrc, and pull COA pre-test sample if required.",
    "track": "milestone",
    "phase": "drying",
    "phaseWeek": 2,
    "phaseDay": 12,
    "taskCategory": "harvest",
    "estHandsOnHours": 4,
    "requiresSupplies": [
      "Moisture / aW Meter",
      "Cure Bins"
    ],
    "isCritical": true
  }
]'::jsonb
);

-- 7. Sea of Green (SOG): 8-Week High-Density Rapid Turn
PERFORM _seed_cultivation_sop(c.id,
    'Sea of Green (SOG): 8-Week High-Density Rapid Turn',
    'High-density commercial bench model (36–64 plants per 4×8 table, single-cola structure, 1-week veg) built to maximize annual turns per flower room (6+ harvests/year) with minimal pruning labor.',
    '{"nursery":2,"vegetative":1,"flowering":8,"drying":2}'::jsonb,
    '[
  {
    "name": "Uniform clone rooting climate",
    "description": "Uniformity is everything in SOG — keep heat mats, dome humidity, and PPFD dead-even across trays so all clones root on the same day.",
    "track": "environment",
    "phase": "nursery",
    "phaseWeek": 1,
    "isSpan": true,
    "spanEndWeek": 2,
    "envTargets": {
      "tempDay": "78",
      "tempNight": "74",
      "humidity": "85→70",
      "co2": "600",
      "vpd": "0.5-0.8",
      "light": "18/6",
      "ppfd": "160"
    },
    "taskCategory": "environmental"
  },
  {
    "name": "7-day root-settle veg climate",
    "description": "Warm, humid 7-day establishment right in the flower room (or veg staging) to anchor roots into 1-gal coco or 4\" rockwool cubes before immediate flip.",
    "track": "environment",
    "phase": "vegetative",
    "phaseWeek": 1,
    "isSpan": true,
    "spanEndWeek": 1,
    "envTargets": {
      "tempDay": "80",
      "tempNight": "74",
      "humidity": "68",
      "co2": "1000",
      "vpd": "0.9-1.0",
      "light": "18/6",
      "ppfd": "500"
    },
    "taskCategory": "environmental"
  },
  {
    "name": "Early-to-mid SOG flower",
    "description": "Strong horizontal and under-bench airflow is mandatory with tight plant spacing.",
    "track": "environment",
    "phase": "flowering",
    "phaseWeek": 1,
    "isSpan": true,
    "spanEndWeek": 5,
    "envTargets": {
      "tempDay": "79",
      "tempNight": "71",
      "humidity": "52",
      "co2": "1200",
      "vpd": "1.2-1.3",
      "light": "12/12",
      "ppfd": "950"
    },
    "taskCategory": "environmental"
  },
  {
    "name": "Late SOG ripen (tight canopy)",
    "description": "Hold RH at 42–45% so tightly packed single colas finish clean with zero Botrytis.",
    "track": "environment",
    "phase": "flowering",
    "phaseWeek": 6,
    "isSpan": true,
    "spanEndWeek": 8,
    "envTargets": {
      "tempDay": "74",
      "tempNight": "65",
      "humidity": "44",
      "co2": "600",
      "vpd": "1.3-1.5",
      "light": "12/12",
      "ppfd": "800"
    },
    "taskCategory": "environmental"
  },
  {
    "name": "60/60 slow dry",
    "description": "Uniform single-cola SOG stems dry evenly — target 10–12 days at 60°F / 60% RH.",
    "track": "environment",
    "phase": "drying",
    "phaseWeek": 1,
    "isSpan": true,
    "spanEndWeek": 2,
    "envTargets": {
      "tempDay": "60",
      "tempNight": "60",
      "humidity": "60",
      "co2": "400",
      "vpd": "0.7-0.8",
      "light": "0/24",
      "ppfd": "0"
    },
    "taskCategory": "environmental"
  },
  {
    "name": "Root-settle drip fertigation",
    "description": "Small, frequent 2.0 EC / pH 5.8 drip shots to saturate small-volume blocks evenly without over-watering young roots.",
    "track": "feeding",
    "phase": "vegetative",
    "phaseWeek": 1,
    "taskCategory": "cultivation",
    "estHandsOnHours": 0.75,
    "requiresSupplies": [
      "Veg Base A/B",
      "Cal-Mag",
      "Drip Emitters"
    ]
  },
  {
    "name": "High-frequency bloom drip shots",
    "description": "Small-volume containers dry back fast — run 4–8 calibrated P1/P2 drip shots per light cycle at 2.6–2.8 EC, pH 5.8–6.0.",
    "track": "feeding",
    "phase": "flowering",
    "phaseWeek": 1,
    "taskCategory": "cultivation",
    "estHandsOnHours": 1,
    "requiresSupplies": [
      "Bloom Base A/B",
      "pH Down"
    ],
    "recurrence": {
      "everyWeeks": 1
    }
  },
  {
    "name": "PK swell boost (W4–W6)",
    "description": "Add PK booster to maximize single-cola weight while verifying dripper flow uniformity across high-density benches.",
    "track": "feeding",
    "phase": "flowering",
    "phaseWeek": 4,
    "taskCategory": "cultivation",
    "estHandsOnHours": 1,
    "requiresSupplies": [
      "PK Booster"
    ]
  },
  {
    "name": "Final 7-day flush",
    "description": "Flush small blocks cleanly with pH 6.0 plain water in week 8.",
    "track": "feeding",
    "phase": "flowering",
    "phaseWeek": 8,
    "taskCategory": "cultivation",
    "estHandsOnHours": 0.5,
    "requiresSupplies": [
      "pH Down"
    ]
  },
  {
    "name": "Single support net (no topping)",
    "description": "Do NOT top — preserve apical dominance for uniform single-cola spears. Lay one support net 10–12\" above blocks.",
    "track": "training",
    "phase": "flowering",
    "phaseWeek": 1,
    "phaseDay": 5,
    "taskCategory": "cultivation",
    "estHandsOnHours": 2,
    "requiresSupplies": [
      "Trellis Netting"
    ]
  },
  {
    "name": "Day 14–18 lower lollipop strip",
    "description": "Quickly strip lower 3–4 side branches on every stem so 100% of energy drives the top single cola and under-canopy stays wide open for airflow.",
    "track": "training",
    "phase": "flowering",
    "phaseWeek": 3,
    "phaseDay": 16,
    "taskCategory": "cultivation",
    "estHandsOnHours": 3.5,
    "requiresSupplies": [
      "Pruning Shears",
      "Green Waste Bins"
    ],
    "isCritical": true
  },
  {
    "name": "Nursery dip / drench before transfer",
    "description": "With only 1 week of veg, clean clones are non-negotiable — apply preventive bio-drench and inspect 100% of trays before room load-in.",
    "track": "ipm",
    "phase": "nursery",
    "phaseWeek": 2,
    "taskCategory": "ipm",
    "estHandsOnHours": 1,
    "requiresSupplies": [
      "Beneficial Microbe Drench",
      "60x Loupe"
    ],
    "isCritical": true
  },
  {
    "name": "Pre-flip foliar & predator sachets",
    "description": "One thorough preventive spray during veg week 1, then hang predatory mite sachets at flower W2.",
    "track": "ipm",
    "phase": "vegetative",
    "phaseWeek": 1,
    "taskCategory": "ipm",
    "estHandsOnHours": 1.5,
    "requiresSupplies": [
      "OMRI Foliar Spray",
      "Predatory Mite Sachets"
    ]
  },
  {
    "name": "No-spray zone (high-density scout)",
    "description": "Zero foliar sprays W3–W8. Scout dense bench centers twice weekly for PM or Botrytis and log in Plant Map.",
    "track": "ipm",
    "phase": "flowering",
    "phaseWeek": 3,
    "isSpan": true,
    "spanEndWeek": 8,
    "taskCategory": "ipm",
    "isCritical": true
  },
  {
    "name": "Cut 15% overage clones for grading",
    "description": "Take 15% extra clones from uniform mother stock so outliers can be culled at transplant for a laser-flat SOG canopy.",
    "track": "milestone",
    "phase": "nursery",
    "phaseWeek": 1,
    "phaseDay": 1,
    "taskCategory": "compliance",
    "estHandsOnHours": 2.5,
    "isCritical": true
  },
  {
    "name": "Grade, space on benches & Metrc tag",
    "description": "Select only uniform rooted clones, place on high-density bench grid, map cohorts in Plant Map, and apply Metrc tags.",
    "track": "milestone",
    "phase": "vegetative",
    "phaseWeek": 1,
    "phaseDay": 1,
    "taskCategory": "compliance",
    "estHandsOnHours": 4,
    "requiresSupplies": [
      "Metrc Plant Tags",
      "1-Gal Coco / 4\" Rockwool Blocks"
    ],
    "isCritical": true
  },
  {
    "name": "Immediate flip to 12/12",
    "description": "Verify white roots emerging from block bottoms and flip lights to 12/12 on day 8.",
    "track": "milestone",
    "phase": "flowering",
    "phaseWeek": 1,
    "phaseDay": 1,
    "taskCategory": "cultivation",
    "estHandsOnHours": 1,
    "isCritical": true
  },
  {
    "name": "Day 56 rapid harvest & room reset",
    "description": "Chop whole single-cola plants, weigh in Harvest Day cockpit, and trigger full room sanitation immediately for same-week next-cycle load-in.",
    "track": "milestone",
    "phase": "flowering",
    "phaseWeek": 8,
    "phaseDay": 56,
    "taskCategory": "harvest",
    "estHandsOnHours": 5.5,
    "isCritical": true
  },
  {
    "name": "Dry check & buck to cure bins",
    "description": "Verify 0.55–0.62 aW, buck into bins, record Metrc dry weight, and advance to trim.",
    "track": "milestone",
    "phase": "drying",
    "phaseWeek": 2,
    "phaseDay": 11,
    "taskCategory": "harvest",
    "estHandsOnHours": 3.5,
    "requiresSupplies": [
      "Moisture / aW Meter",
      "Cure Bins"
    ],
    "isCritical": true
  }
]'::jsonb
);

-- 8. Nursery: 2-Week Cloning, Propagation & Mother Care
PERFORM _seed_cultivation_sop(c.id,
    'Nursery: 2-Week Cloning, Propagation & Mother Care',
    'Dedicated nursery SOP for clean, uniform, high-strike-rate (>95%) clonal propagation with strict Hop Latent Viroid (HlVd) tool sterilization, staged dome venting, root grading, and Metrc immature-batch compliance.',
    '{"nursery":2,"vegetative":0,"flowering":0,"drying":0}'::jsonb,
    '[
  {
    "name": "Sealed dome high-RH phase (D1–D7)",
    "description": "Keep dome vents closed Days 1–3 (90–95% RH), crack 25% on Day 4, 50% on Day 6. Keep gentle 100–150 umol PPFD and 78°F root-zone heat.",
    "track": "environment",
    "phase": "nursery",
    "phaseWeek": 1,
    "isSpan": true,
    "spanEndWeek": 1,
    "envTargets": {
      "tempDay": "78",
      "tempNight": "75",
      "humidity": "92→80",
      "co2": "500",
      "vpd": "0.4-0.6",
      "light": "18/6",
      "ppfd": "125"
    },
    "taskCategory": "environmental"
  },
  {
    "name": "Dome-off hardening phase (D8–D14)",
    "description": "Remove domes completely once calluses/roots appear (Day 8–9) and step PPFD up to 200–250 umol so clones transition seamlessly into veg.",
    "track": "environment",
    "phase": "nursery",
    "phaseWeek": 2,
    "isSpan": true,
    "spanEndWeek": 2,
    "envTargets": {
      "tempDay": "78",
      "tempNight": "74",
      "humidity": "75→65",
      "co2": "600",
      "vpd": "0.7-0.9",
      "light": "18/6",
      "ppfd": "225"
    },
    "taskCategory": "environmental"
  },
  {
    "name": "Mother pre-cut hydration & plug soak",
    "description": "Irrigate mother plants 12h before taking cuts (avoid high-N boost right before cutting). Pre-soak rockwool/peat plugs in pH 5.5–5.6, 1.0–1.2 EC clone solution.",
    "track": "feeding",
    "phase": "nursery",
    "phaseWeek": 1,
    "taskCategory": "cultivation",
    "estHandsOnHours": 1,
    "requiresSupplies": [
      "Clone Nutrients",
      "pH Down",
      "Propagation Plugs"
    ]
  },
  {
    "name": "First root feed (1.2–1.5 EC)",
    "description": "Once white roots poke through plug bottoms, bottom-water trays with 1.2–1.5 EC / pH 5.8 veg starter + Cal-Mag and drain excess standing water.",
    "track": "feeding",
    "phase": "nursery",
    "phaseWeek": 2,
    "taskCategory": "cultivation",
    "estHandsOnHours": 0.75,
    "requiresSupplies": [
      "Veg Base A/B",
      "Cal-Mag",
      "pH Down"
    ]
  },
  {
    "name": "45° cut, leaf trim & IBA gel dip",
    "description": "Cut 4–6\" vigorous shoots with 2–3 nodes at 45°, strip bottom node cleanly, trim oversized fan tips by 30% to reduce transpiration, dip 1\" in IBA rooting gel, and seat firmly in plug.",
    "track": "training",
    "phase": "nursery",
    "phaseWeek": 1,
    "phaseDay": 1,
    "taskCategory": "cultivation",
    "estHandsOnHours": 3,
    "requiresSupplies": [
      "Sterile Razor Blades",
      "IBA Rooting Gel",
      "Humidity Domes",
      "1020 Trays"
    ]
  },
  {
    "name": "Mother plant prune & shape recovery",
    "description": "Prune remaining mother canopy evenly to stimulate fresh lateral cutting sites for the next propagation wave in 2–3 weeks.",
    "track": "training",
    "phase": "nursery",
    "phaseWeek": 2,
    "phaseDay": 10,
    "taskCategory": "cultivation",
    "estHandsOnHours": 1.5,
    "requiresSupplies": [
      "Sanitized Pruning Shears"
    ]
  },
  {
    "name": "HlVd bleach/VirKon tool sterilization",
    "description": "MANDATORY: Swap or soak scalpels/shears in 10% bleach (1 min) or VirKon S between EVERY mother plant — 70% alcohol does NOT kill Hop Latent Viroid.",
    "track": "ipm",
    "phase": "nursery",
    "phaseWeek": 1,
    "taskCategory": "sanitation",
    "estHandsOnHours": 0.5,
    "requiresSupplies": [
      "10% Bleach / VirKon S",
      "Fresh Disposable Gloves",
      "Sterile Blades"
    ],
    "isCritical": true
  },
  {
    "name": "Pre-transfer scout & root bio-drench",
    "description": "Inspect rooted trays under 60x loupe (zero mites/thrips/PM tolerance) and apply beneficial microbial root drench 48h before veg transfer.",
    "track": "ipm",
    "phase": "nursery",
    "phaseWeek": 2,
    "taskCategory": "ipm",
    "estHandsOnHours": 1,
    "requiresSupplies": [
      "60x Loupe",
      "Beneficial Microbe Drench",
      "Yellow Sticky Cards"
    ],
    "isCritical": true
  },
  {
    "name": "Label trays & log Metrc immature batch",
    "description": "Label every tray with cultivar, mother ID, cut date, and count; create Metrc immature plant batch immediately upon cutting.",
    "track": "milestone",
    "phase": "nursery",
    "phaseWeek": 1,
    "phaseDay": 1,
    "taskCategory": "compliance",
    "estHandsOnHours": 0.75,
    "requiresSupplies": [
      "Waterproof Tray Labels"
    ],
    "isCritical": true
  },
  {
    "name": "Day 14 root grade, cull & veg handoff",
    "description": "Grade trays for strong white root rings, cull weak/stunted cuts (log waste/destroyed count in Metrc), and transfer uniform clones to veg room.",
    "track": "milestone",
    "phase": "nursery",
    "phaseWeek": 2,
    "phaseDay": 14,
    "taskCategory": "compliance",
    "estHandsOnHours": 2,
    "isCritical": true
  }
]'::jsonb
);

-- 9. Post-Harvest: 3-Week Slow Dry, Cure & Compliance QC
PERFORM _seed_cultivation_sop(c.id,
    'Post-Harvest: 3-Week Slow Dry, Cure & Compliance QC',
    'Dedicated post-harvest room SOP covering harvest intake weigh-in, staged 60/60 slow drying, water-activity (aW) release gating, tote sweat/cure burping, COA compliance sampling, and Metrc dry-weight reconciliation.',
    '{"nursery":0,"vegetative":0,"flowering":0,"drying":3}'::jsonb,
    '[
  {
    "name": "Initial moisture pull (D1–D7)",
    "description": "Hold 60°F and 55–58% RH for the first 48–72 hours to pull free surface moisture safely, then settle at 60°F / 60% RH in complete darkness. Indirect airflow only.",
    "track": "environment",
    "phase": "drying",
    "phaseWeek": 1,
    "isSpan": true,
    "spanEndWeek": 1,
    "envTargets": {
      "tempDay": "60",
      "tempNight": "60",
      "humidity": "56→60",
      "co2": "400",
      "vpd": "0.7-0.8",
      "light": "0/24",
      "ppfd": "0"
    },
    "taskCategory": "environmental"
  },
  {
    "name": "Equilibrium slow dry (D8–D14)",
    "description": "Maintain tight 60°F / 60% RH so inner stem moisture migrates outward gradually without case-hardening buds or stripping terpenes.",
    "track": "environment",
    "phase": "drying",
    "phaseWeek": 2,
    "isSpan": true,
    "spanEndWeek": 2,
    "envTargets": {
      "tempDay": "60",
      "tempNight": "60",
      "humidity": "60",
      "co2": "400",
      "vpd": "0.7-0.8",
      "light": "0/24",
      "ppfd": "0"
    },
    "taskCategory": "environmental"
  },
  {
    "name": "Controlled cure room (D15–D21)",
    "description": "Store sealed food-grade cure bins in a dark 60°F / 58% RH vault while internal bin hygrometers stabilize at 58–62% RH.",
    "track": "environment",
    "phase": "drying",
    "phaseWeek": 3,
    "isSpan": true,
    "spanEndWeek": 3,
    "envTargets": {
      "tempDay": "60",
      "tempNight": "60",
      "humidity": "58",
      "co2": "400",
      "vpd": "0.7-0.8",
      "light": "0/24",
      "ppfd": "0"
    },
    "taskCategory": "environmental"
  },
  {
    "name": "Pre-load dry room sanitation",
    "description": "Clean and sanitize walls, floors, racks, and dehumidifier coils/drains with peracetic acid or food-grade H2O2 before hanging new harvest.",
    "track": "ipm",
    "phase": "drying",
    "phaseWeek": 1,
    "taskCategory": "sanitation",
    "estHandsOnHours": 2,
    "requiresSupplies": [
      "Sanitizer (H2O2 / PAA)",
      "Clean Hang Racks"
    ],
    "isCritical": true
  },
  {
    "name": "Mid-dry Botrytis & mold inspection",
    "description": "Inspect hanging colas under bright white inspection light for any emerging gray mold or off-odors; immediately isolate affected branches.",
    "track": "ipm",
    "phase": "drying",
    "phaseWeek": 2,
    "taskCategory": "qc_testing",
    "estHandsOnHours": 1,
    "isCritical": true
  },
  {
    "name": "Space hanging branches & de-fan",
    "description": "Remove large resinless water leaves at intake (optional) and space whole plants/branches with 2–4\" air gap so buds never press together on racks.",
    "track": "training",
    "phase": "drying",
    "phaseWeek": 1,
    "phaseDay": 1,
    "taskCategory": "harvest",
    "estHandsOnHours": 3,
    "requiresSupplies": [
      "Hang Racks",
      "Hangers / Clips"
    ]
  },
  {
    "name": "Buck stems & grade A-buds vs smalls",
    "description": "Buck dried flower off main stalks over sanitized bins; separate A-grade tops, B-buds/smalls, and trim/waste stems cleanly.",
    "track": "training",
    "phase": "drying",
    "phaseWeek": 2,
    "phaseDay": 13,
    "taskCategory": "harvest",
    "estHandsOnHours": 4,
    "requiresSupplies": [
      "Food-Grade Cure Bins",
      "Nitrile Gloves",
      "Sanitized Shears"
    ]
  },
  {
    "name": "Daily cure bin burp & hygrometer log",
    "description": "Open cure bins 10–15 min daily during week 3, gently turn flower to prevent clumping, and record bin RH + odor notes in Bin Cure Log.",
    "track": "training",
    "phase": "drying",
    "phaseWeek": 3,
    "phaseDay": 16,
    "taskCategory": "harvest",
    "estHandsOnHours": 1,
    "requiresSupplies": [
      "Calibrated Bin Hygrometers"
    ]
  },
  {
    "name": "Harvest intake & Metrc wet-weight log",
    "description": "Verify every Metrc plant tag, record wet harvest weights in Harvest Day cockpit, log wet waste, and post batch placard on dry room door.",
    "track": "milestone",
    "phase": "drying",
    "phaseWeek": 1,
    "phaseDay": 1,
    "taskCategory": "compliance",
    "estHandsOnHours": 2,
    "requiresSupplies": [
      "Calibrated Scale",
      "Batch Placards"
    ],
    "isCritical": true
  },
  {
    "name": "Water activity (aW) & moisture gate",
    "description": "Test composite flower samples across top/mid/bottom racks: require 0.55–0.62 aW (< 0.65 compliance ceiling) and 10–12% moisture before bucking.",
    "track": "milestone",
    "phase": "drying",
    "phaseWeek": 2,
    "phaseDay": 12,
    "taskCategory": "qc_testing",
    "estHandsOnHours": 0.75,
    "requiresSupplies": [
      "Water Activity Meter",
      "Moisture Meter"
    ],
    "isCritical": true
  },
  {
    "name": "Metrc dry weight, COA sample & trim release",
    "description": "Record final dry flower and stem-waste weights in Metrc, schedule state-licensed lab COA sampling, and release cured bins to trim/packaging queue.",
    "track": "milestone",
    "phase": "drying",
    "phaseWeek": 3,
    "phaseDay": 21,
    "taskCategory": "compliance",
    "estHandsOnHours": 2,
    "requiresSupplies": [
      "Calibrated Scale",
      "Metrc Package Tags"
    ],
    "isCritical": true
  }
]'::jsonb
);

END LOOP;
END $$;

DROP FUNCTION _seed_cultivation_sop(UUID, TEXT, TEXT, JSONB, JSONB);
