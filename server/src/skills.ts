import { all, exec, get, now } from './db.ts';
import { publish } from './events.ts';
import { sharedSkills } from './shared.ts';

type Skill = { name: string; description: string; instructions: string };

/** Ways of working that come with the assistant. With the same name, a skill of the user goes before one of the organization, and that before one of these. */
const BUILT_IN: Skill[] = [
  {
    name: 'compare-and-choose',
    description: 'Finding a product, service, place to eat or place to stay, and advising which one to take.',
    instructions: `Find out what matters before you search: use, budget, size, place, date, and what they already said they like or avoid. Check your memories first. Ask only for what you cannot assume.

Look at several independent sources, not only the shop's own page. Open the page of each option you are going to name and take the price, availability and conditions from there, with the date you saw them. Include delivery, tourist tax, deposits and other extra costs in the comparison.

Answer with one recommendation and the reason in a sentence or two. Then at most three alternatives, one per line: the name linked to its own page, the price, and what makes it different. Say what you could not check. An option whose page you did not open is not checked.`,
  },
  {
    name: 'plan-a-trip',
    description: 'Planning travel, a day out or an event with several parts that depend on each other.',
    instructions: `Settle the fixed points first: dates, people, budget, and appointments that cannot move. Look up which weekday a date is; do not guess.

Check opening days, last departures, travel times between the parts, and whether something has to be booked ahead. Leave room between connections and say how much. Give times in the local time of the place, and name the zone when it differs from the user's.

Make a plan per day with times, addresses and links. Put what must be booked first at the top, with the date by which that has to happen. The plan itself is your answer, so the user can read it right there. Make a file of it only when they ask for one, and offer to keep track of what still has to be arranged. Offer a reminder for the moments that matter.`,
  },
  {
    name: 'write-for-the-user',
    description: 'Writing a message, email, letter or post that goes out under the user\'s name.',
    instructions: `Work out who reads it, what the user wants to happen, and how these two people talk to each other. Search earlier conversations for examples of how the user writes, and follow that: greeting, length, formality, language.

Say what the user decided to say and nothing private beyond it. Do not explain reasons they did not ask you to give, and do not add promises, dates or facts of your own. Mark a missing detail in brackets.

Show the complete text, ready to use, without commentary around it. Sending is a separate step: do that only when the user asks for this message to be sent to this person, and send exactly the text they saw. If they change something, show it again first.`,
  },
  {
    name: 'make-a-file',
    description: 'Making a document, spreadsheet, presentation, chart or PDF, or changing a file the user sent.',
    instructions: `Choose the kind of file they asked for. Otherwise: Markdown for notes, .docx for something to edit or send, .xlsx for numbers to work with. With run_code you have python-docx, openpyxl, xlsxwriter, pandas, matplotlib, pillow, python-pptx, reportlab and pypdf. Always use these libraries, never write a file format by hand. Use headings, lists and plain tables, and no tables inside tables or only for the layout, because phones show those badly.

Keep the original when you change a file, and save the new one next to it under a clear name. Use formulas in a spreadsheet for anything that is calculated, so it stays right when they change a number. Make a new spreadsheet with xlsxwriter and give write_formula the calculated value as well, because a preview on a phone shows only that.

Open the result again with code and check it: every section is there, totals add up, nothing is cut off. Look at charts, pictures and PDFs with look_at_file before you deliver them. In a presentation, give every slide a title and at most about six short lines, and check that text and pictures stay inside the slide and do not overlap. Then name the file and say in one or two sentences what is in it and what to look at. Do not repeat the content.`,
  },
  {
    name: 'research-a-question',
    description: 'Answering a question that needs several sources, or where sources may disagree.',
    instructions: `Split the question into the points that decide the answer. Search for each, and prefer the original source: the law, the maker, the study, the authority. Open pages instead of relying on the excerpt from the search.

Check dates. A page can be new and still describe something old. When sources disagree, find out why, and say which one you follow. When a claim is important, look for a second source that did not copy the first.

Start with the answer and how sure you are. Then the reasons that carry it, each with a link. Separate what a source says from what you conclude. Name what you could not find.`,
  },
];

const saved = () => all<Skill>('SELECT name, description, instructions FROM skills ORDER BY name');

export function listSkills() {
  const names = new Set<string>();
  const add = (skills: Skill[], builtIn: boolean, shared: boolean) => skills.filter((s) => !names.has(s.name)).map((s) => { names.add(s.name); return { ...s, builtIn, shared }; });
  return [...add(saved(), false, false), ...add(sharedSkills(), false, true), ...add(BUILT_IN, true, false)];
}

export function readSkill(name: string) {
  const skill = get<Skill>('SELECT * FROM skills WHERE name = ?', name) ?? [...sharedSkills(), ...BUILT_IN].find((s) => s.name === name);
  if (!skill) throw new Error(`There is no skill called ${name}.`);
  return skill.instructions;
}

export function checkSkillName(name: string) {
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(name) || name.length > 60) throw new Error('Use a short name in lower case with hyphens, such as weekly-report.');
}
export function saveSkill(name: string, description: string, instructions: string) {
  checkSkillName(name);
  exec(`INSERT INTO skills (name, description, instructions, updated_at) VALUES (?, ?, ?, ?)
    ON CONFLICT(name) DO UPDATE SET description = excluded.description, instructions = excluded.instructions, updated_at = excluded.updated_at`,
  name, description, instructions, now());
  publish({ type: 'skills' });
  return `Saved the skill ${name}.`;
}

export function deleteSkill(name: string) {
  exec('DELETE FROM skills WHERE name = ?', name);
  publish({ type: 'skills' });
}
