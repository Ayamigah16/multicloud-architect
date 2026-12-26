import { PATTERNS } from '../../core/catalog/patterns';
import { PROVIDERS } from '../../core/catalog/providers';
import type { RequirementsInput } from '../../core/requirements';
import { estimatePeakRpsFromUsers } from '../../core/sizing';
import {
  AVAILABILITY_TARGETS,
  COMPLIANCE_FRAMEWORKS,
  COMPLIANCE_LABELS,
  GEOGRAPHIES,
  GEOGRAPHY_LABELS,
  OPS_CAPACITIES,
  OPS_LABELS,
  PATTERN_IDS,
  PRIORITY_KEYS,
  PRIORITY_LABELS,
  PROVIDER_IDS,
  SKILL_LABELS,
  TECH_SKILLS,
  TECH_SKILL_LABELS,
  TRAFFIC_LABELS,
  TRAFFIC_PATTERNS,
  WORKLOAD_LABELS,
  WORKLOAD_TYPES,
  type SkillLevel,
} from '../../core/types';
import { Chips, NumberInput, Section, Select, Slider, TextArea, TextInput, Toggle } from './Fields';

export type Update = (path: string[], value: unknown) => void;

interface Props {
  draft: RequirementsInput;
  update: Update;
  errors: Record<string, string>;
}

const SKILL_OPTIONS = SKILL_LABELS.map((label, value) => ({ value: value as SkillLevel, label }));
const providerOptions = PROVIDER_IDS.map((id) => ({ value: id, label: PROVIDERS[id].shortName }));

export function RequirementsForm({ draft: d, update, errors: e }: Props) {
  const estimate = estimatePeakRpsFromUsers(d.scale.monthlyActiveUsers, d.scale.trafficPattern);
  return (
    <form className="form" onSubmit={(ev) => ev.preventDefault()} noValidate>
      <Section title="Project" hint="Who the proposal is for">
        <div className="grid">
          <TextInput label="Project name" value={d.project.name} onChange={(v) => update(['project', 'name'], v)} error={e['project.name']} />
          <TextInput label="Client" value={d.project.client} onChange={(v) => update(['project', 'client'], v)} error={e['project.client']} />
          <Select
            label="Workload type"
            value={d.project.workloadType}
            options={WORKLOAD_TYPES.map((w) => ({ value: w, label: WORKLOAD_LABELS[w] }))}
            onChange={(v) => update(['project', 'workloadType'], v)}
          />
          <TextArea
            label="Context (appears in the executive summary)"
            value={d.project.summary}
            placeholder="e.g. Acme is moving its customer portal off a co-located data centre ahead of a contract renewal in Q3."
            onChange={(v) => update(['project', 'summary'], v)}
            error={e['project.summary']}
          />
        </div>
      </Section>

      <Section title="Scale & availability" hint="Drives sizing">
        <div className="grid">
          <NumberInput label="Monthly active users" value={d.scale.monthlyActiveUsers} step={1000} onChange={(v) => update(['scale', 'monthlyActiveUsers'], Math.round(v))} error={e['scale.monthlyActiveUsers']} />
          <NumberInput
            label="Peak requests / second"
            value={d.scale.peakRps}
            min={1}
            onChange={(v) => update(['scale', 'peakRps'], v)}
            error={e['scale.peakRps']}
            help={`Typical for this audience: ~${estimate} req/s`}
            suffix={
              <button type="button" className="link-btn" onClick={() => update(['scale', 'peakRps'], estimate)} title="Estimate from monthly active users">
                Estimate
              </button>
            }
          />
          <Select
            label="Traffic pattern"
            value={d.scale.trafficPattern}
            options={TRAFFIC_PATTERNS.map((t) => ({ value: t, label: TRAFFIC_LABELS[t] }))}
            onChange={(v) => update(['scale', 'trafficPattern'], v)}
          />
          <Select
            label="Availability target"
            value={d.scale.availabilityTarget}
            options={AVAILABILITY_TARGETS.map((a) => ({ value: a, label: `${a}%` }))}
            onChange={(v) => update(['scale', 'availabilityTarget'], v)}
          />
          <NumberInput label="Database size (GB)" value={d.data.databaseGb} min={1} step={10} onChange={(v) => update(['data', 'databaseGb'], v)} error={e['data.databaseGb']} />
          <NumberInput label="Object storage (GB)" value={d.data.objectStorageGb} step={100} onChange={(v) => update(['data', 'objectStorageGb'], v)} error={e['data.objectStorageGb']} />
          <NumberInput label="Internet egress (GB / month)" value={d.data.monthlyEgressGb} step={100} onChange={(v) => update(['data', 'monthlyEgressGb'], v)} error={e['data.monthlyEgressGb']} />
        </div>
        <div className="toggles">
          <Toggle label="Multi-region disaster recovery" checked={d.scale.multiRegion} onChange={(v) => update(['scale', 'multiRegion'], v)} help="Always on at 99.99%" />
          <Toggle label="CDN for static assets" checked={d.features.cdn} onChange={(v) => update(['features', 'cdn'], v)} />
          <Toggle label="Caching layer" checked={d.features.cache} onChange={(v) => update(['features', 'cache'], v)} />
          <Toggle label="Background jobs / queues" checked={d.features.asyncProcessing} onChange={(v) => update(['features', 'asyncProcessing'], v)} />
        </div>
      </Section>

      <Section title="Budget">
        <div className="grid">
          <NumberInput label="Monthly infrastructure budget" prefix="$" step={100} value={d.budget.monthlyUsd} onChange={(v) => update(['budget', 'monthlyUsd'], v)} error={e['budget.monthlyUsd']} />
          <NumberInput label="Implementation budget (optional)" prefix="$" step={1000} value={d.budget.implementationUsd} onChange={(v) => update(['budget', 'implementationUsd'], v)} error={e['budget.implementationUsd']} />
        </div>
      </Section>

      <Section title="Compliance & security">
        <Chips
          label="Frameworks in scope"
          options={COMPLIANCE_FRAMEWORKS.map((f) => ({ value: f, label: COMPLIANCE_LABELS[f] }))}
          selected={d.compliance.frameworks}
          onChange={(v) => update(['compliance', 'frameworks'], v)}
          help="Providers without a required attestation are excluded automatically."
        />
        <div className="grid">
          <Select
            label="Data residency"
            value={d.compliance.dataResidency}
            options={GEOGRAPHIES.map((g) => ({ value: g, label: GEOGRAPHY_LABELS[g] }))}
            onChange={(v) => update(['compliance', 'dataResidency'], v)}
          />
        </div>
        <div className="toggles">
          <Toggle label="Require a web application firewall" checked={d.compliance.waf} onChange={(v) => update(['compliance', 'waf'], v)} help="Always on for HIPAA, PCI DSS and FedRAMP" />
        </div>
      </Section>

      <Section title="Team" hint="Skills shape the recommendation">
        <h4 className="sub">Cloud provider experience</h4>
        <div className="grid five">
          {PROVIDER_IDS.map((id) => (
            <Select key={id} label={PROVIDERS[id].shortName} value={d.team.providerSkills[id]} options={SKILL_OPTIONS} onChange={(v) => update(['team', 'providerSkills', id], v)} />
          ))}
        </div>
        <h4 className="sub">Technical skills</h4>
        <div className="grid five">
          {TECH_SKILLS.map((s) => (
            <Select key={s} label={TECH_SKILL_LABELS[s]} value={d.team.techSkills[s]} options={SKILL_OPTIONS} onChange={(v) => update(['team', 'techSkills', s], v)} />
          ))}
        </div>
        <div className="grid">
          <Select
            label="Operations capacity"
            value={d.team.opsCapacity}
            options={OPS_CAPACITIES.map((o) => ({ value: o, label: OPS_LABELS[o] }))}
            onChange={(v) => update(['team', 'opsCapacity'], v)}
          />
          <NumberInput label="Team size" value={d.team.size} min={1} onChange={(v) => update(['team', 'size'], Math.round(v))} error={e['team.size']} />
        </div>
      </Section>

      <Section title="Priorities & preferences">
        <div className="sliders">
          {PRIORITY_KEYS.map((k) => (
            <Slider key={k} label={PRIORITY_LABELS[k]} value={d.preferences.priorities[k]} onChange={(v) => update(['preferences', 'priorities', k], v)} />
          ))}
        </div>
        <Chips label="Preferred providers" options={providerOptions} selected={d.preferences.preferredProviders} onChange={(v) => update(['preferences', 'preferredProviders'], v)} help="A small scoring bonus, not a guarantee." />
        <Chips label="Exclude providers" options={providerOptions} selected={d.preferences.excludedProviders} onChange={(v) => update(['preferences', 'excludedProviders'], v)} />
        <Chips
          label="Exclude operating models"
          options={PATTERN_IDS.map((p) => ({ value: p, label: PATTERNS[p].name }))}
          selected={d.preferences.excludedPatterns}
          onChange={(v) => update(['preferences', 'excludedPatterns'], v)}
        />
        <div className="grid">
          <Select
            label="Options in proposal"
            value={d.preferences.optionCount}
            options={[
              { value: 2, label: '2 options' },
              { value: 3, label: '3 options' },
            ]}
            onChange={(v) => update(['preferences', 'optionCount'], v)}
          />
        </div>
      </Section>

      <Section title="Your details & branding" hint="Shown on the cover" defaultOpen={false}>
        <div className="grid">
          <TextInput label="Your name" value={d.consultant.name} onChange={(v) => update(['consultant', 'name'], v)} />
          <TextInput label="Company" value={d.consultant.company} onChange={(v) => update(['consultant', 'company'], v)} />
          <TextInput label="Email" type="email" value={d.consultant.email} onChange={(v) => update(['consultant', 'email'], v)} />
          <NumberInput label="Day rate (0 hides fees)" prefix="$" step={50} value={d.consultant.dailyRateUsd} onChange={(v) => update(['consultant', 'dailyRateUsd'], v)} error={e['consultant.dailyRateUsd']} />
          <div className="field">
            <label htmlFor="accent">Accent colour</label>
            <input id="accent" type="color" value={d.branding.accentColor} onChange={(ev) => update(['branding', 'accentColor'], ev.target.value)} />
          </div>
        </div>
      </Section>
    </form>
  );
}
