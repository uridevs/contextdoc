import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';

// docs/progress.html draws itself from one JSON block, in English and Spanish. These rules keep
// that data well formed and the two languages in step, so the page never shows a half update.

const pagePath = join(import.meta.dirname, '..', 'docs', 'progress.html');
const dataBlock = /<script type="application\/json" id="progress-data">([\s\S]*?)<\/script>/;
const statuses = ['done', 'in-progress', 'planned'];
const isoDay = /^\d{4}-\d{2}-\d{2}$/;
// The list the page draws, in order: an epic has two digits and `kind: "epic"`, a milestone is a number.
const plan = [0, 1, '01', '02', '03', '04', '05', '06', '07', '08', '09', 5, 6, 7, 8, 9];

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
type Node = Record<string, Json>;

function readData(html: string): unknown {
  const match = dataBlock.exec(html);
  if (match?.[1] === undefined) {
    throw new Error('no <script type="application/json" id="progress-data"> block');
  }
  return JSON.parse(match[1]);
}

function isNode(value: unknown): value is Node {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function nodes(value: unknown): Node[] {
  return Array.isArray(value) ? value.filter(isNode) : [];
}

function items(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function isStatus(value: unknown): boolean {
  return typeof value === 'string' && statuses.includes(value);
}

function isDay(value: unknown): boolean {
  return typeof value === 'string' && isoDay.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`));
}

// Every string in the data, with where it sits, to find empty ones.
function strings(value: unknown, path: string): [string, string][] {
  if (typeof value === 'string') {
    return [[path, value]];
  }
  if (Array.isArray(value)) {
    return value.flatMap((item, index) => strings(item, `${path}[${String(index)}]`));
  }
  if (isNode(value)) {
    return Object.entries(value).flatMap(([key, item]) => strings(item, `${path}.${key}`));
  }
  return [];
}

function languageProblems(lang: string, data: Node): string[] {
  const problems: string[] = [];
  const milestones = nodes(data['milestones']);
  milestones.forEach((milestone, index) => {
    const where = `${lang}.milestones[${String(index)}]`;
    if (!isStatus(milestone['status'])) {
      problems.push(`${where}: status must be done, in-progress or planned`);
    }
    nodes(milestone['tasks']).forEach((task, taskIndex) => {
      if (!isStatus(task['status'])) {
        problems.push(`${where}.tasks[${String(taskIndex)}]: status must be done, in-progress or planned`);
      }
    });
    if (milestone['status'] === 'done') {
      if (!isDay(milestone['date'])) problems.push(`${where}: a done milestone has a date`);
      if (items(milestone['built']).length === 0) problems.push(`${where}: a done milestone has built items`);
      if (typeof milestone['why'] !== 'string') problems.push(`${where}: a done milestone has a why`);
      if (items(milestone['see']).length === 0) problems.push(`${where}: a done milestone has see items`);
    }
  });
  if (JSON.stringify(milestones.map((milestone) => milestone['n'])) !== JSON.stringify(plan)) {
    problems.push(`${lang}: milestones 0 and 1, epics 01 to 09 and milestones 5 to 9, in that order`);
  }
  milestones.forEach((milestone, index) => {
    if ((milestone['kind'] === 'epic') !== (typeof milestone['n'] === 'string')) {
      problems.push(`${lang}.milestones[${String(index)}]: an epic, and only an epic, has kind epic and two digits`);
    }
  });
  if (milestones.filter((milestone) => milestone['status'] === 'in-progress').length > 1) {
    problems.push(`${lang}: at most one milestone is in-progress`);
  }
  const firstNotDone = milestones.findIndex((milestone) => milestone['status'] !== 'done');
  if (firstNotDone >= 0 && milestones.slice(firstNotDone).some((milestone) => milestone['status'] === 'done')) {
    problems.push(`${lang}: no done milestone comes after one that is not done`);
  }
  for (const [path, text] of strings(data, lang)) {
    if (text.trim() === '') {
      problems.push(`${path}: is empty`);
    }
  }
  return problems;
}

function countsOf(data: Node): Record<string, number> {
  const today = isNode(data['today']) ? data['today'] : {};
  const explain = isNode(data['explain']) ? data['explain'] : {};
  const milestones = nodes(data['milestones']);
  return {
    works: items(today['works']).length,
    notYet: items(today['notYet']).length,
    steps: items(explain['steps']).length,
    words: items(explain['words']).length,
    built: milestones.reduce((sum, milestone) => sum + items(milestone['built']).length, 0),
    see: milestones.reduce((sum, milestone) => sum + items(milestone['see']).length, 0),
  };
}

// The shape both languages must share: what a translation must never change.
function skeletonOf(data: Node): unknown {
  return nodes(data['milestones']).map((milestone) => ({
    n: milestone['n'],
    kind: milestone['kind'] ?? 'milestone',
    status: milestone['status'],
    date: milestone['date'] ?? null,
    hasVersion: 'version' in milestone,
    built: items(milestone['built']).length,
    see: items(milestone['see']).length,
    tasks: nodes(milestone['tasks']).map((task) => task['status']),
  }));
}

function triesOf(data: Node): unknown[] {
  const today = isNode(data['today']) ? data['today'] : {};
  return nodes(today['works']).map((work) => work['try']);
}

function progressProblems(data: unknown): string[] {
  if (!isNode(data)) {
    return ['the progress data is not an object'];
  }
  const problems: string[] = [];
  if (!isDay(data['updated'])) {
    problems.push('updated: must be a YYYY-MM-DD date');
  }
  const en = data['en'];
  const es = data['es'];
  if (!isNode(en)) problems.push('en: is missing');
  if (!isNode(es)) problems.push('es: is missing');
  if (!isNode(en) || !isNode(es)) {
    return problems;
  }
  problems.push(...languageProblems('en', en), ...languageProblems('es', es));
  if (JSON.stringify(skeletonOf(en)) !== JSON.stringify(skeletonOf(es))) {
    problems.push('en and es: milestones, dates, versions or tasks differ');
  }
  const enCounts = countsOf(en);
  const esCounts = countsOf(es);
  for (const [name, count] of Object.entries(enCounts)) {
    if (esCounts[name] !== count) {
      problems.push(`en and es: ${name} has ${String(count)} items in en and ${String(esCounts[name])} in es`);
    }
  }
  if (JSON.stringify(triesOf(en)) !== JSON.stringify(triesOf(es))) {
    problems.push('en and es: every try is the same in both languages');
  }
  return problems;
}

// The few parts of a browser that the page's own script uses, enough to read what it draws.
class FakeElement {
  className = '';
  children: (FakeElement | string)[] = [];
  appendChild(child: FakeElement | string): void {
    this.children.push(child);
  }
  setAttribute(): void {
    // Attributes do not change the text that is drawn.
  }
  get textContent(): string {
    return this.children.map((child) => (typeof child === 'string' ? child : child.textContent)).join('');
  }
  set textContent(text: string) {
    this.children = text === '' ? [] : [text];
  }
  withClass(name: string): FakeElement[] {
    const inside = this.children.flatMap((child) => (typeof child === 'string' ? [] : child.withClass(name)));
    return this.className.split(' ').includes(name) ? [this, ...inside] : inside;
  }
}

// The label with the state of each milestone and epic, as the page draws it in one language.
function drawnStates(html: string, lang: string): { n: Json; epic: boolean; label: string }[] {
  const script = /<script>([\s\S]*?)<\/script>/.exec(html)?.[1] ?? '';
  const app = new FakeElement();
  const data = new FakeElement();
  data.textContent = dataBlock.exec(html)?.[1] ?? '';
  runInNewContext(script, {
    document: {
      documentElement: {},
      getElementById: (id: string) => (id === 'app' ? app : data),
      createElement: () => new FakeElement(),
      createTextNode: (text: string) => text,
    },
    location: { search: `?lang=${lang}` },
  });
  const labels = app.withClass('pill').map((pill) => pill.textContent);
  const drawn = nodes(((readData(html) as Node)[lang] as Node)['milestones']);
  expect(labels).toHaveLength(drawn.length);
  return drawn.map((item, index) => ({
    n: item['n'] ?? null,
    epic: item['kind'] === 'epic',
    label: labels[index] ?? '',
  }));
}

describe('docs/progress.html', () => {
  const html = readFileSync(pagePath, 'utf8');

  it('holds a progress-data block that parses as JSON', () => {
    expect(() => readData(html)).not.toThrow();
  });

  it('keeps its data well formed and the two languages in step', () => {
    expect(progressProblems(readData(html))).toEqual([]);
  });

  it('gives the state of an epic in the feminine in Spanish, and of a milestone in the masculine', () => {
    // Every state is drawn for both kinds, whatever the page says today.
    const labels = (status: string, epic: boolean): string[] => {
      const all = html.replace(/"status": "[a-z-]+"/g, `"status": "${status}"`);
      return [...new Set(drawnStates(all, 'es').filter((item) => item.epic === epic).map((item) => item.label))];
    };
    expect(labels('planned', true)).toEqual(['Prevista']);
    expect(labels('planned', false)).toEqual(['Previsto']);
    expect(labels('done', true)).toEqual(['Hecha']);
    expect(labels('done', false)).toEqual(['Hecho']);
    expect(drawnStates(html, 'es').filter((item) => item.epic && item.label === 'Previsto')).toEqual([]);
  });
});

describe('the progress page rules', () => {
  const page = readData(readFileSync(pagePath, 'utf8')) as Node;
  const broken = (change: (copy: { updated: Json; en: Node; es: Node }) => void): unknown => {
    const copy = JSON.parse(JSON.stringify(page)) as { updated: Json; en: Node; es: Node };
    change(copy);
    return copy;
  };
  const milestone = (data: Node, index: number): Node => nodes(data['milestones'])[index] ?? {};

  it('refuses an updated day that is not YYYY-MM-DD', () => {
    expect(progressProblems(broken((d) => (d.updated = '17/12/2026')))).toContain('updated: must be a YYYY-MM-DD date');
  });

  it('refuses a page without both languages', () => {
    expect(progressProblems(broken((d) => delete (d as Partial<typeof d>).es))).toContain('es: is missing');
  });

  it('refuses a status outside done, in-progress and planned', () => {
    expect(progressProblems(broken((d) => (milestone(d.en, 2)['status'] = 'started')))).toContain(
      'en.milestones[2]: status must be done, in-progress or planned',
    );
    expect(
      progressProblems(broken((d) => (nodes(milestone(d.es, 1)['tasks'])[0] ?? {})['status'] = 'ok')),
    ).toContain('es.milestones[1].tasks[0]: status must be done, in-progress or planned');
  });

  it('refuses two milestones in progress, and a done one after one that is not done', () => {
    // Two milestones are set in progress, so the case holds whatever the page says today.
    const problems = progressProblems(
      broken((d) => {
        milestone(d.en, 2)['status'] = 'in-progress';
        milestone(d.en, 3)['status'] = 'in-progress';
      }),
    );
    expect(problems).toContain('en: at most one milestone is in-progress');

    // The one before is set as planned for the same reason.
    const out = progressProblems(
      broken((d) => {
        milestone(d.en, 2)['status'] = 'planned';
        milestone(d.en, 3)['status'] = 'done';
      }),
    );
    expect(out).toContain('en: no done milestone comes after one that is not done');
  });

  it('refuses a done milestone without its date, built, why or see', () => {
    const problems = progressProblems(
      broken((d) => {
        const first = milestone(d.en, 0);
        delete first['date'];
        first['built'] = [];
        delete first['why'];
        first['see'] = [];
      }),
    );
    expect(problems).toEqual(
      expect.arrayContaining([
        'en.milestones[0]: a done milestone has a date',
        'en.milestones[0]: a done milestone has built items',
        'en.milestones[0]: a done milestone has a why',
        'en.milestones[0]: a done milestone has see items',
      ]),
    );
  });

  it('refuses languages whose milestones or tasks differ', () => {
    // Whatever the page says today, the Spanish task gets a status its English twin does not have.
    const otherStatus = (status: Json | undefined): string => (status === 'done' ? 'planned' : 'done');
    expect(
      progressProblems(
        broken((d) => {
          const task = nodes(milestone(d.es, 1)['tasks'])[0] ?? {};
          task['status'] = otherStatus(task['status']);
        }),
      ),
    ).toContain('en and es: milestones, dates, versions or tasks differ');
    const withVersion = (data: Node): Node => nodes(data['milestones']).find((item) => 'version' in item) ?? {};
    expect(progressProblems(broken((d) => delete withVersion(d.es)['version']))).toContain(
      'en and es: milestones, dates, versions or tasks differ',
    );
  });

  it('refuses an epic that is missing, out of its place or shown as a milestone', () => {
    const order = 'es: milestones 0 and 1, epics 01 to 09 and milestones 5 to 9, in that order';
    expect(progressProblems(broken((d) => items(d.es['milestones']).splice(4, 1)))).toContain(order);
    expect(
      progressProblems(broken((d) => items(d.es['milestones']).splice(4, 0, ...items(d.es['milestones']).splice(5, 1)))),
    ).toContain(order);
    expect(progressProblems(broken((d) => delete milestone(d.es, 2)['kind']))).toContain(
      'es.milestones[2]: an epic, and only an epic, has kind epic and two digits',
    );
  });

  it('refuses an epic whose state differs between languages', () => {
    expect(progressProblems(broken((d) => (milestone(d.es, 2)['status'] = 'planned')))).toContain(
      'en and es: milestones, dates, versions or tasks differ',
    );
  });

  it('refuses languages with a different number of items', () => {
    expect(
      progressProblems(broken((d) => items((d.es['today'] as Node)['notYet']).pop())),
    ).toContain('en and es: notYet has 3 items in en and 2 in es');
  });

  it('refuses a try that differs between languages', () => {
    expect(
      progressProblems(broken((d) => ((nodes((d.es['today'] as Node)['works'])[1] ?? {})['try'] = 'pnpm lint .'))),
    ).toContain('en and es: every try is the same in both languages');
  });

  it('refuses an empty text', () => {
    expect(progressProblems(broken((d) => (d.es['state'] = ' ')))).toContain('es.state: is empty');
  });
});
