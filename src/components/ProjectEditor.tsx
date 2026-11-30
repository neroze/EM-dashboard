// The add / edit project dialog, shared by the Projects board and the
// Overview: a Jira idea (or epic) key, how to track it, a name, start and
// deadline, and — when editing — which linked epics count.
import { useState } from 'react';
import type { ProjectInput, ProjectTrack } from '../api.ts';
import { Select } from './Select.tsx';

export function ProjectEditor({ value, onCancel, onSave }: { value: ProjectInput; onCancel: () => void; onSave: (v: ProjectInput) => Promise<void> }) {
  const [v, setV] = useState<ProjectInput>(value);
  // a different idea: the listed epics (and what was left out) belong to the old one
  const rekeyed = !!value.id && (v.key.trim() !== value.key || (v.track ?? 'auto') !== (value.track ?? 'auto'));
  const [err, setErr] = useState('');
  const [saving, setSaving] = useState(false);
  return (
    <div className="sheet-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onCancel()}>
      <div className="sheet">
        <header className="sheet-head">
          <h2>{v.id ? 'Edit project' : 'Add project'}</h2>
          <div className="spacer" />
          <button type="button" onClick={onCancel}>Cancel</button>
          <button type="button" className="primary" disabled={saving} onClick={async () => {
            setErr(''); setSaving(true);
            try { await onSave(rekeyed ? { ...v, excludedEpics: undefined, linkedEpics: undefined } : v); } catch (e: any) { setErr(String(e?.message ?? e)); } finally { setSaving(false); }
          }}>{saving ? 'Fetching from Jira…' : 'Save'}</button>
        </header>
        <section>
          <label>Jira idea <input placeholder="IDEA-42" value={v.key} onChange={(e) => setV({ ...v, key: e.target.value.toUpperCase() })} /></label>
          <p className="muted small">The idea the project’s epics are linked to (its key, or paste its Jira link). Its linked epics and their tickets are pulled from Jira. A single epic key works too.</p>
          <label className="block">Track <Select value={v.track ?? 'auto'} onChange={(t: ProjectTrack) => setV({ ...v, track: t })} options={[
            { value: 'auto', label: 'Auto — by the issue’s type in Jira' },
            { value: 'idea', label: 'Idea — its linked epics and their tasks' },
            { value: 'epic', label: 'Epic — its own tasks (or the issue itself)' },
          ]} /></label>
          <p className="muted small">
            Auto: an Idea follows its linked epics; an Epic uses its own tasks (an epic with no tasks of its own falls back to its linked epics);
            a Task or Story counts on its own. Progress always comes from the tasks’ estimates and time.
            {!rekeyed && value.tracked && <> Last pull: <b>{value.issueType || 'issue'}</b>, read as {value.tracked === 'idea' ? 'an idea (linked epics)' : 'an epic (its own tasks)'}.</>}
          </p>
          {rekeyed && <p className="muted small">Changed: what was pulled for {value.key} is dropped and {v.key.trim() || 'the new key'} is pulled from Jira again on save.</p>}
          <label className="block">Name <input value={v.name} placeholder="Optional — defaults to the idea’s title" onChange={(e) => setV({ ...v, name: e.target.value })} /></label>
          <div className="row wrap">
            <label>Start <input type="date" value={v.startDate} onChange={(e) => setV({ ...v, startDate: e.target.value })} /></label>
            <label>Deadline <input type="date" value={v.deadline} min={v.startDate} onChange={(e) => setV({ ...v, deadline: e.target.value })} /></label>
          </div>
        </section>
        {!rekeyed && !!v.linkedEpics?.length && (
          <section>
            <h3>Epics in this project <span className="muted small">· {v.linkedEpics.length - (v.excludedEpics?.length ?? 0)} of {v.linkedEpics.length}</span></h3>
            <p className="muted small">Capacity is for one team: leave out epics owned by other teams, or phases you don’t want in this forecast.
              Left-out epics drop out of every figure.</p>
            <div className="epic-pick">
              {v.linkedEpics.map((e) => {
                const on = !(v.excludedEpics ?? []).includes(e.key);
                return (
                  <label key={e.key} className="epic-pick-row">
                    <input type="checkbox" checked={on} onChange={() => setV({ ...v,
                      excludedEpics: on ? [...(v.excludedEpics ?? []), e.key] : (v.excludedEpics ?? []).filter((k) => k !== e.key) })} />
                    <span><b>{e.key}</b> {e.summary} <span className="muted small">· {e.status}</span></span>
                  </label>
                );
              })}
            </div>
          </section>
        )}
        {err && <div className="banner">{err}</div>}
      </div>
    </div>
  );
}

