// Builds the HealthTrack iOS shortcuts and signs them with the macOS `shortcuts` CLI:
//
//   public/shortcuts/HealthTrack.shortcut         — sends Health samples of the last days (automation)
//   public/shortcuts/HealthTrack Strong.shortcut  — share sheet: sends a CSV exported from Strong
//
//   npm run build:shortcuts                      # ingest URL from VITE_SUPABASE_URL (.env)
//   npm run build:shortcuts -- --url https://<ref>.supabase.co/functions/v1/ingest
//
// The URL and the personal token are import questions: Shortcuts asks for them when the file is
// added, so the published files contain no secrets. The payload format is documented in
// supabase/functions/_shared/shortcut-text.ts.

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------------------
// What the main shortcut reads from Health
// ---------------------------------------------------------------------------

/**
 * [metric key in HealthTrack, Find Health Samples type (the plist value, English), name in the
 * Russian Health app]. Types Shortcuts cannot read (Time in Daylight, Physical Effort) and
 * workouts are only available through the full export.
 */
const HEALTH_TYPES: [string, string, string][] = [
  ['steps', 'Steps', 'Шаги'],
  ['distance', 'Walking + Running Distance', 'Ходьба и бег'],
  ['distance_cycling', 'Cycling Distance', 'Велоспорт'],
  ['active_energy', 'Active Calories', 'Активная энергия'],
  ['basal_energy', 'Resting Calories', 'Энергия покоя'],
  ['exercise_min', 'Exercise Time', 'Упражнения'],
  ['stand_min', 'Stand Time', 'Время стоя'],
  ['stand_hour', 'Stand Hour', 'Часы с разминкой'],
  ['flights', 'Flights Climbed', 'Пролеты'],
  ['heart_rate', 'Heart Rate', 'Пульс'],
  ['resting_hr', 'Resting Heart Rate', 'Пульс в покое'],
  ['walking_hr', 'Walking Heart Rate Average', 'Пульс при ходьбе'],
  ['hrv', 'Heart Rate Variability', 'Вариабельность пульса'],
  ['hr_recovery', 'Heart Rate Recovery, 1 min', 'Восстановление пульса'],
  ['vo2max', 'VO2 Max', 'Кардиотренированность'],
  ['respiratory_rate', 'Respiratory Rate', 'Частота дыхания'],
  ['spo2', 'Oxygen Saturation', 'Кислород в крови'],
  ['wrist_temp', 'Sleep Wrist Temperature', 'Температура запястья'],
  ['sleep', 'Sleep', 'Сон'],
  ['weight', 'Weight', 'Вес'],
  ['body_fat', 'Body Fat Percentage', 'Процент жира'],
  ['lean_mass', 'Lean Body Mass', 'Безжировая масса'],
  ['bmi', 'Body Mass Index', 'Индекс массы тела'],
  ['calories_in', 'Dietary Calories', 'Энергия (питание)'],
  ['protein', 'Protein', 'Белки'],
  ['fat', 'Total Fat', 'Жиры'],
  ['carbs', 'Carbohydrates', 'Углеводы'],
  ['fiber', 'Fiber', 'Клетчатка'],
  ['sugar', 'Sugar', 'Сахар'],
  ['sodium', 'Sodium', 'Натрий'],
  ['cholesterol', 'Dietary Cholesterol', 'Холестерин'],
  ['walking_speed', 'Walking Speed', 'Скорость ходьбы'],
  ['step_length', 'Step Length', 'Длина шага'],
  ['walking_asymmetry', 'Walking Asymmetry', 'Асимметрия ходьбы'],
  ['double_support', 'Double Support Time', 'Двойная опора'],
  ['walking_steadiness', 'Walking Steadiness', 'Устойчивость ходьбы'],
  ['stair_up_speed', 'Stair Speed: Up', 'Подъем по лестнице'],
  ['stair_down_speed', 'Stair Speed: Down', 'Спуск по лестнице'],
  ['six_min_walk', 'Six-Minute Walk', 'Шестиминутная ходьба'],
  ['headphone_audio', 'Headphone Audio Exposure', 'Громкость в наушниках'],
  ['env_audio', 'Environmental Audio Exposure', 'Шум окружения'],
];

/** Instantaneous samples: the end date equals the start date, so it is not sent. */
const POINT_METRICS = new Set([
  'heart_rate', 'resting_hr', 'walking_hr', 'hrv', 'hr_recovery', 'vo2max', 'respiratory_rate', 'spo2', 'weight',
  'body_fat', 'lean_mass', 'bmi', 'walking_speed', 'step_length', 'walking_asymmetry', 'double_support',
  'walking_steadiness', 'stair_up_speed', 'stair_down_speed', 'six_min_walk',
]);

/** Full days sent before today; every run re-sends them, so a missed run fixes itself. */
const DAYS_BACK = 2;

// ---------------------------------------------------------------------------
// Property list writer
// ---------------------------------------------------------------------------

class Real {
  value: number;
  constructor(value: number) {
    this.value = value;
  }
}

type Plist = string | number | boolean | Real | Plist[] | { [key: string]: Plist };

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function plistXml(value: Plist, indent = ''): string {
  const next = `${indent}\t`;
  if (typeof value === 'string') return `${indent}<string>${esc(value)}</string>`;
  if (typeof value === 'boolean') return `${indent}<${value}/>`;
  if (typeof value === 'number') {
    if (!Number.isInteger(value)) throw new Error(`Use Real for ${value}`);
    return `${indent}<integer>${value}</integer>`;
  }
  if (value instanceof Real) return `${indent}<real>${value.value}</real>`;
  if (Array.isArray(value)) {
    return value.length ? `${indent}<array>\n${value.map((v) => plistXml(v, next)).join('\n')}\n${indent}</array>` : `${indent}<array/>`;
  }
  const keys = Object.keys(value).sort();
  if (!keys.length) return `${indent}<dict/>`;
  return `${indent}<dict>\n${keys.map((k) => `${next}<key>${esc(k)}</key>\n${plistXml(value[k], next)}`).join('\n')}\n${indent}</dict>`;
}

function plistDocument(root: Plist): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
${plistXml(root)}
</plist>
`;
}

// ---------------------------------------------------------------------------
// Shortcut building blocks
// ---------------------------------------------------------------------------

const OBJ = '￼';

/** Stable UUIDs, so rebuilding the same shortcut gives the same file. */
function uuid(shortcut: string, name: string): string {
  const h = createHash('sha1').update(`healthtrack:${shortcut}:${name}`).digest('hex').toUpperCase();
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-A${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/** A reference to an action's output (a "magic variable"), optionally with aggrandizements. */
interface Ref {
  uuid: string;
  name: string;
  aggrandizements?: Plist[];
}

const property = (name: string): Plist => ({ Type: 'WFPropertyVariableAggrandizement', PropertyName: name });

/** "2026-10-24 08:00:00 +0300" — the format of the Health export, read by parseTs(). */
const DATE_FORMAT: Plist = {
  Type: 'WFDateFormatVariableAggrandizement',
  WFDateFormatStyle: 'Custom',
  WFDateFormat: 'yyyy-MM-dd HH:mm:ss Z',
  WFISO8601IncludeTime: false,
};

function attachment(ref: Ref | 'ExtensionInput'): Plist {
  if (ref === 'ExtensionInput') return { Type: 'ExtensionInput' };
  return {
    OutputName: ref.name,
    OutputUUID: ref.uuid,
    Type: 'ActionOutput',
    ...(ref.aggrandizements?.length ? { Aggrandizements: ref.aggrandizements } : {}),
  };
}

function tokenAttachment(ref: Ref | 'ExtensionInput'): Plist {
  return { Value: attachment(ref), WFSerializationType: 'WFTextTokenAttachment' };
}

/** Text with variables: plain strings and references, joined. */
function tokenString(...parts: (string | Ref)[]): Plist {
  let string = '';
  const attachmentsByRange: Record<string, Plist> = {};
  for (const p of parts) {
    if (typeof p === 'string') string += p;
    else {
      attachmentsByRange[`{${string.length}, 1}`] = attachment(p);
      string += OBJ;
    }
  }
  return { Value: { attachmentsByRange, string }, WFSerializationType: 'WFTextTokenString' };
}

function dictionaryField(items: [string, Plist][]): Plist {
  return {
    Value: {
      WFDictionaryFieldValueItems: items.map(([key, value]) => ({
        WFItemType: 0,
        WFKey: tokenString(key),
        WFValue: value,
      })),
    },
    WFSerializationType: 'WFDictionaryFieldValue',
  };
}

type Action = { WFWorkflowActionIdentifier: string; WFWorkflowActionParameters: { [key: string]: Plist } };

const action = (id: string, params: { [key: string]: Plist }): Action => ({
  WFWorkflowActionIdentifier: `is.workflow.actions.${id}`,
  WFWorkflowActionParameters: params,
});

const comment = (text: string) => action('comment', { WFCommentActionText: text });

interface ImportQuestion {
  index: number;
  text: string;
  defaultValue: string;
}

class ShortcutBuilder {
  readonly actions: Action[] = [];
  readonly questions: ImportQuestion[] = [];
  readonly name: string;
  constructor(name: string) {
    this.name = name;
  }

  add(a: Action): this {
    this.actions.push(a);
    return this;
  }

  /** Adds an action with an output and returns a reference to it. */
  output(key: string, outputName: string, build: (id: string) => Action, customName?: string): Ref {
    const id = uuid(this.name, key);
    const a = build(id);
    a.WFWorkflowActionParameters.UUID = id;
    if (customName) a.WFWorkflowActionParameters.CustomOutputName = customName;
    this.actions.push(a);
    return { uuid: id, name: customName ?? outputName };
  }

  /** A Text action whose value Shortcuts asks for when the shortcut is added. */
  question(key: string, label: string, text: string, defaultValue: string): Ref {
    this.questions.push({ index: this.actions.length, text, defaultValue });
    return this.output(key, 'Text', () => action('gettext', { WFTextActionText: defaultValue }), label);
  }

  /** POST `body` and show the server's `message` as a notification. */
  send(url: (string | Ref)[], token: Ref, contentType: string, body: Ref | 'ExtensionInput'): void {
    const response = this.output('request', 'Contents of URL', () =>
      action('downloadurl', {
        WFURL: tokenString(...url),
        WFHTTPMethod: 'POST',
        WFHTTPHeaders: dictionaryField([
          ['Authorization', tokenString('Bearer ', token)],
          ['Content-Type', tokenString(contentType)],
        ]),
        WFHTTPBodyType: 'File',
        WFRequestVariable: tokenAttachment(body),
        WFFormValues: { Value: { WFDictionaryFieldValueItems: [] }, WFSerializationType: 'WFDictionaryFieldValue' },
      }),
    );
    const dict = this.output('response', 'Dictionary', () => action('detect.dictionary', { WFInput: tokenAttachment(response) }));
    const message = this.output('message', 'Dictionary Value', () =>
      action('getvalueforkey', { WFInput: tokenAttachment(dict), WFDictionaryKey: 'message', WFGetDictionaryValueType: 'Value' }),
    );
    this.add(action('notification', { WFNotificationActionTitle: 'HealthTrack', WFNotificationActionBody: tokenString(message), WFNotificationActionSound: false }));
  }

  build(icon: { glyph: number; color: number }, extra: { [key: string]: Plist } = {}): Plist {
    return {
      WFWorkflowActions: this.actions as unknown as Plist[],
      WFWorkflowClientVersion: '2700.0.4',
      WFWorkflowHasOutputFallback: false,
      WFWorkflowIcon: { WFWorkflowIconGlyphNumber: icon.glyph, WFWorkflowIconStartColor: icon.color },
      WFWorkflowImportQuestions: this.questions.map((q) => ({
        ActionIndex: q.index,
        Category: 'Parameter',
        DefaultValue: q.defaultValue,
        ParameterKey: 'WFTextActionText',
        Text: q.text,
      })),
      WFWorkflowInputContentItemClasses: [],
      WFWorkflowMinimumClientVersion: 900,
      WFWorkflowMinimumClientVersionString: '900',
      WFWorkflowName: this.name,
      WFWorkflowOutputContentItemClasses: [],
      WFWorkflowTypes: [],
      ...extra,
    };
  }
}

const URL_QUESTION = 'Адрес сервера HealthTrack (раздел «Источники» → «Автовыгрузка»)';
const TOKEN_QUESTION = 'Токен HealthTrack (ht_…, создаётся в разделе «Источники»)';

// ---------------------------------------------------------------------------
// HealthTrack: Health samples → ingest
// ---------------------------------------------------------------------------

function healthSync(ingestUrl: string): Plist {
  const s = new ShortcutBuilder('HealthTrack');
  s.add(
    comment(
      'HealthTrack отправляет данные «Здоровья» за последние дни на ваш сервер. Повторная отправка ничего не дублирует.\n\n' +
        'Автоматически: Быстрые команды → Автоматизация → «+» → Время суток (например, 9:00 и 21:00) → «Запускать сразу» → эта команда.\n\n' +
        'Если iOS сообщит, что в действии «Найти образцы здоровья» не выбран тип, нажмите на тип и выберите его из списка: подсказка — в имени результата действия.',
    ),
  );
  const url = s.question('url', 'Адрес сервера', URL_QUESTION, ingestUrl);
  const token = s.question('token', 'Токен', TOKEN_QUESTION, 'ht_');

  s.add(comment(`Окно выгрузки: с полуночи ${DAYS_BACK} дн. назад до текущего момента. Чтобы догнать пропуск, увеличьте число дней.`));
  const now = s.output('now', 'Date', () => action('date', { WFDateActionMode: 'Current Date' }), 'Сейчас');
  const today = s.output('today', 'Adjusted Date', () => action('adjustdate', { WFAdjustOperation: 'Get Start of Day', WFDate: tokenString(now) }), 'Начало дня');
  const since = s.output(
    'since',
    'Adjusted Date',
    () =>
      action('adjustdate', {
        WFAdjustOperation: 'Subtract',
        WFDate: tokenString(today),
        WFDuration: { Value: { Magnitude: String(DAYS_BACK), Unit: 'days' }, WFSerializationType: 'WFQuantityFieldValue' },
      }),
    'Начало окна',
  );

  s.add(comment('Найти образцы здоровья: по одному действию на тип данных, начиная с «Начала окна».'));
  const found = HEALTH_TYPES.map(([key, label, ru]) => ({
    key,
    ref: s.output(
      `find:${key}`,
      'Health Samples',
      () =>
        action('filter.health.quantity', {
          WFContentItemFilter: {
            Value: {
              WFActionParameterFilterPrefix: 1,
              WFContentPredicateBoundedDate: false,
              WFActionParameterFilterTemplates: [
                {
                  Bounded: true,
                  Operator: 4,
                  Property: 'Type',
                  Removable: false,
                  Values: { Enumeration: { Value: label, WFSerializationType: 'WFStringSubstitutableState' } },
                },
                { Bounded: true, Operator: 2, Property: 'Start Date', Removable: false, Values: { Date: tokenAttachment(since) } },
              ],
            },
            WFSerializationType: 'WFContentPredicateTableTemplate',
          },
        }),
      ru,
    ),
  }));

  // How this phone prints decimals ("1234,5" or "1,234.5"): the server learns it from here.
  const probe = s.output('probe', 'Number', () => action('number', { WFNumberActionNumber: new Real(1234.5) }), 'Образец числа');

  const parts: (string | Ref)[] = [
    'HEALTHTRACK/1\nnow: ',
    { ...now, aggrandizements: [DATE_FORMAT] },
    '\nsince: ',
    { ...since, aggrandizements: [DATE_FORMAT] },
    '\nnumber: ',
    probe,
    '\n',
  ];
  for (const { key, ref } of found) {
    const field = (f: string, prop: string, date = false) => {
      parts.push(`#${key} ${f}\n`, { ...ref, aggrandizements: date ? [property(prop), DATE_FORMAT] : [property(prop)] }, '\n');
    };
    field('start', 'Start Date', true);
    if (!POINT_METRICS.has(key)) field('end', 'End Date', true);
    field('value', 'Value');
    if (key !== 'sleep' && key !== 'stand_hour') field('unit', 'Unit');
    field('source', 'Source');
  }
  const payload = s.output('payload', 'Text', () => action('gettext', { WFTextActionText: tokenString(...parts) }), 'Данные');

  s.add(comment('Отправка на сервер. Ответ сервера показывается уведомлением.'));
  s.send([url], token, 'text/plain; charset=utf-8', payload);
  return s.build({ glyph: 59754, color: 4282601983 });
}

// ---------------------------------------------------------------------------
// HealthTrack Strong: share sheet → ingest?format=strong
// ---------------------------------------------------------------------------

function strongUpload(ingestUrl: string): Plist {
  const s = new ShortcutBuilder('HealthTrack Strong');
  s.add(
    comment(
      'Отправляет CSV из Strong в HealthTrack: Strong → Профиль → Настройки → «Экспорт данных» → в меню «Поделиться» выберите эту команду. ' +
        'Можно отправлять всю историю: повторы не задваиваются. Пульс и калории тренировки HealthTrack возьмёт с Apple Watch при следующей выгрузке команды HealthTrack.',
    ),
  );
  const url = s.question('url', 'Адрес сервера', URL_QUESTION, ingestUrl);
  const token = s.question('token', 'Токен', TOKEN_QUESTION, 'ht_');
  s.send([url, '?format=strong'], token, 'text/csv', 'ExtensionInput');
  return s.build(
    { glyph: 62264, color: 4251333119 },
    {
      WFWorkflowTypes: ['ActionExtension'],
      WFWorkflowInputContentItemClasses: ['WFGenericFileContentItem'],
      WFWorkflowHasShortcutInputVariables: true,
    },
  );
}

// ---------------------------------------------------------------------------
// Checks, signing
// ---------------------------------------------------------------------------

/** Every reference must point to an earlier action; every placeholder must have a reference. */
function check(root: Plist): void {
  const actions = (root as { WFWorkflowActions: Action[] }).WFWorkflowActions;
  const seen = new Set<string>();
  const walk = (v: Plist, at: number) => {
    if (Array.isArray(v)) v.forEach((x) => walk(x, at));
    else if (v && typeof v === 'object' && !(v instanceof Real)) {
      const o = v as { [k: string]: Plist };
      if (typeof o.OutputUUID === 'string' && !seen.has(o.OutputUUID)) throw new Error(`Action ${at} uses an output that is not defined before it`);
      if (o.attachmentsByRange && typeof o.string === 'string') {
        const marks = [...o.string].reduce<number[]>((acc, ch, i) => (ch === OBJ ? [...acc, i] : acc), []);
        const keys = Object.keys(o.attachmentsByRange as object).map((k) => Number(/\{(\d+),/.exec(k)![1]));
        // positions are UTF-16 offsets; our strings are BMP-only, so code points == code units
        if (marks.join() !== keys.sort((a, b) => a - b).join()) throw new Error(`Action ${at}: placeholders do not match attachments`);
      }
      Object.values(o).forEach((x) => walk(x, at));
    }
  };
  actions.forEach((a, i) => {
    walk(a.WFWorkflowActionParameters as Plist, i);
    const id = a.WFWorkflowActionParameters.UUID;
    if (typeof id === 'string') seen.add(id);
  });
}

function ingestUrlFromEnv(): string | null {
  const arg = process.argv.indexOf('--url');
  if (arg > 0) return process.argv[arg + 1];
  let base = process.env.VITE_SUPABASE_URL;
  if (!base && existsSync('.env')) base = /^VITE_SUPABASE_URL=(.+)$/m.exec(readFileSync('.env', 'utf8'))?.[1]?.trim();
  return base ? `${base.replace(/\/$/, '')}/functions/v1/ingest` : null;
}

const ingestUrl = ingestUrlFromEnv();
if (!ingestUrl) throw new Error('Укажите адрес: --url https://<ref>.supabase.co/functions/v1/ingest или VITE_SUPABASE_URL в .env');

const outDir = join('public', 'shortcuts');
const tmpDir = join('node_modules', '.cache', 'healthtrack-shortcuts');
mkdirSync(outDir, { recursive: true });
rmSync(tmpDir, { recursive: true, force: true });
mkdirSync(tmpDir, { recursive: true });

for (const [name, root] of [
  ['HealthTrack', healthSync(ingestUrl)],
  ['HealthTrack Strong', strongUpload(ingestUrl)],
] as const) {
  check(root);
  const unsigned = join(tmpDir, `${name}.shortcut`);
  writeFileSync(unsigned, plistDocument(root));
  execFileSync('plutil', ['-lint', unsigned], { stdio: 'pipe' });
  const signed = join(outDir, `${name}.shortcut`);
  if (process.platform !== 'darwin') {
    console.warn(`${name}: подпись доступна только на macOS, неподписанный файл — ${unsigned}`);
    continue;
  }
  execFileSync('shortcuts', ['sign', '--mode', 'anyone', '--input', unsigned, '--output', signed], { stdio: 'inherit' });
  console.log(`${signed}: ${(readFileSync(signed).length / 1024).toFixed(0)} КБ, ${(root as { WFWorkflowActions: unknown[] }).WFWorkflowActions.length} действий`);
}
