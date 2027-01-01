import { useState } from 'react';
import { api, type Skill } from '../api';
import { useAction } from '../hooks';
import { t } from '../i18n';
import { Notice, Sheet } from '../ui';

export type SkillForm = Pick<Skill, 'name' | 'description' | 'instructions'>;
export const skillName = (id: string) => id.replace(/-/g, ' ').replace(/^./, (c) => c.toUpperCase());
/** The server keeps names in small letters with hyphens. */
const skillId = (name: string) => name.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || `skill-${[...name].reduce((n, c) => (n * 31 + c.codePointAt(0)!) % 1e9, 7)}`;

export function SkillEditor({ start, path, onDone }: { start: SkillForm; /** Where it is saved: of this person, or for everyone. */ path: '/skills' | '/organization/skills'; onDone: () => void }) {
  const [form, setForm] = useState(start);
  const { busy, error, run } = useAction();
  return (
    <Sheet keep title={t('Save a skill')} onClose={onDone}><form className="in-sheet" onSubmit={(e) => { e.preventDefault(); void run(async () => {
      const { description, instructions } = form, id = skillId(form.name);
      await api.put(`${path}/${encodeURIComponent(id)}`, { description, instructions });
      // For everyone the old name would stay beside the new one.
      if (path !== '/skills' && start.name && start.name !== id) await api.delete(`${path}/${start.name}`);
      onDone();
    }); }}><div className="stack">
      <label>{t('Name')}<input required data-first={start.name ? undefined : ''} maxLength={60} placeholder={t('Weekly report')} value={skillName(form.name)} onChange={(e) => setForm({ ...form, name: e.target.value })} /></label>
      <label>{t('When to use it')}<input required maxLength={500} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} /></label>
      <label>{t('Instructions')}<textarea required rows={10} maxLength={20_000} value={form.instructions} onChange={(e) => setForm({ ...form, instructions: e.target.value })} /></label>
      </div><div className="foot"><Notice>{error}</Notice><div className="row choices"><button className="primary" disabled={busy}>{t('Save')}</button><button type="button" onClick={onDone}>{t('Cancel')}</button></div></div>
    </form></Sheet>
  );
}
