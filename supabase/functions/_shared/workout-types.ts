// Normalised workout activity types shared by HealthKit exports, Health Auto Export and Strong.

export interface ActivityTypeInfo {
  key: string;
  label: string;
  /** Broad group used for training-load splits. */
  group: 'strength' | 'cardio' | 'sport' | 'mobility' | 'other';
}

const TYPES: ActivityTypeInfo[] = [
  { key: 'strength', label: 'Силовая', group: 'strength' },
  { key: 'functional_strength', label: 'Функциональная силовая', group: 'strength' },
  { key: 'core', label: 'Кор', group: 'strength' },
  { key: 'hiit', label: 'ВИИТ', group: 'cardio' },
  { key: 'walking', label: 'Ходьба', group: 'cardio' },
  { key: 'running', label: 'Бег', group: 'cardio' },
  { key: 'cycling', label: 'Велосипед', group: 'cardio' },
  { key: 'swimming', label: 'Плавание', group: 'cardio' },
  { key: 'elliptical', label: 'Эллипс', group: 'cardio' },
  { key: 'rowing', label: 'Гребля', group: 'cardio' },
  { key: 'stairs', label: 'Лестница', group: 'cardio' },
  { key: 'hiking', label: 'Хайкинг', group: 'cardio' },
  { key: 'mixed_cardio', label: 'Кардио', group: 'cardio' },
  { key: 'cross_training', label: 'Кросс-тренинг', group: 'cardio' },
  { key: 'jump_rope', label: 'Скакалка', group: 'cardio' },
  { key: 'dance', label: 'Танцы', group: 'cardio' },
  { key: 'soccer', label: 'Футбол', group: 'sport' },
  { key: 'basketball', label: 'Баскетбол', group: 'sport' },
  { key: 'tennis', label: 'Теннис', group: 'sport' },
  { key: 'volleyball', label: 'Волейбол', group: 'sport' },
  { key: 'hockey', label: 'Хоккей', group: 'sport' },
  { key: 'boxing', label: 'Бокс', group: 'sport' },
  { key: 'martial_arts', label: 'Единоборства', group: 'sport' },
  { key: 'climbing', label: 'Скалолазание', group: 'sport' },
  { key: 'skiing', label: 'Лыжи', group: 'sport' },
  { key: 'snowboarding', label: 'Сноуборд', group: 'sport' },
  { key: 'yoga', label: 'Йога', group: 'mobility' },
  { key: 'pilates', label: 'Пилатес', group: 'mobility' },
  { key: 'flexibility', label: 'Растяжка', group: 'mobility' },
  { key: 'cooldown', label: 'Заминка', group: 'mobility' },
  { key: 'mind_body', label: 'Майндфулнес', group: 'mobility' },
  { key: 'other', label: 'Другое', group: 'other' },
];

const BY_KEY = new Map(TYPES.map((t) => [t.key, t]));

// Keyword → key, checked in order (first match wins). Works for HK enum names and free text.
const KEYWORDS: [RegExp, string][] = [
  [/functional/i, 'functional_strength'],
  [/strength|weight ?lifting|силов/i, 'strength'],
  [/core ?training/i, 'core'],
  [/high ?intensity|hiit/i, 'hiit'],
  [/jump ?rope/i, 'jump_rope'],
  [/hik/i, 'hiking'],
  [/walk|ходьб/i, 'walking'],
  [/run|бег/i, 'running'],
  [/cycl|bike|вело/i, 'cycling'],
  [/swim|плав/i, 'swimming'],
  [/elliptical|эллипс/i, 'elliptical'],
  [/row/i, 'rowing'],
  [/stair|step ?training/i, 'stairs'],
  [/mixed ?cardio|cardio/i, 'mixed_cardio'],
  [/cross ?training/i, 'cross_training'],
  [/dance|танц/i, 'dance'],
  [/soccer|football|футбол/i, 'soccer'],
  [/basketball/i, 'basketball'],
  [/tennis/i, 'tennis'],
  [/volleyball/i, 'volleyball'],
  [/hockey/i, 'hockey'],
  [/kickboxing|boxing|бокс/i, 'boxing'],
  [/martial|wrestling/i, 'martial_arts'],
  [/climb/i, 'climbing'],
  [/snowboard/i, 'snowboarding'],
  [/ski/i, 'skiing'],
  [/yoga|йог/i, 'yoga'],
  [/pilates/i, 'pilates'],
  [/flexib|stretch|растяж/i, 'flexibility'],
  [/cooldown|cool ?down/i, 'cooldown'],
  [/mind ?and ?body|mindful/i, 'mind_body'],
];

/** "HKWorkoutActivityTypeTraditionalStrengthTraining" | "Outdoor Walk" | "running" → key */
export function normalizeActivityType(raw: string | null | undefined): string {
  if (!raw) return 'other';
  if (BY_KEY.has(raw)) return raw;
  const name = raw.replace(/^HKWorkoutActivityType/, '');
  for (const [re, key] of KEYWORDS) if (re.test(name)) return key;
  const snake = name
    .replace(/([a-z])([A-Z])/g, '$1_$2')
    .replace(/[^A-Za-z0-9]+/g, '_')
    .toLowerCase()
    .replace(/^_|_$/g, '');
  return snake || 'other';
}

export function activityInfo(key: string): ActivityTypeInfo {
  return BY_KEY.get(key) ?? { key, label: key.replace(/_/g, ' '), group: 'other' };
}
