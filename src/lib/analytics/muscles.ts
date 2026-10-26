// Maps exercise names (Strong's English names, plus common Russian ones) to muscle groups.

export type MuscleGroup =
  | 'chest'
  | 'back'
  | 'shoulders'
  | 'biceps'
  | 'triceps'
  | 'quads'
  | 'hamstrings'
  | 'glutes'
  | 'adductors'
  | 'calves'
  | 'abs'
  | 'forearms'
  | 'cardio'
  | 'other';

export const MUSCLE_LABELS: Record<MuscleGroup, string> = {
  chest: 'Грудь',
  back: 'Спина',
  shoulders: 'Плечи',
  biceps: 'Бицепс',
  triceps: 'Трицепс',
  quads: 'Квадрицепс',
  hamstrings: 'Бицепс бедра',
  glutes: 'Ягодицы',
  adductors: 'Приводящие',
  calves: 'Икры',
  abs: 'Пресс',
  forearms: 'Предплечья',
  cardio: 'Кардио',
  other: 'Другое',
};

/** Groups that make up a balanced program (used for imbalance checks). */
export const MAJOR_GROUPS: MuscleGroup[] = ['chest', 'back', 'shoulders', 'biceps', 'triceps', 'quads', 'hamstrings', 'glutes'];

export const PUSH_GROUPS: MuscleGroup[] = ['chest', 'shoulders', 'triceps'];
export const PULL_GROUPS: MuscleGroup[] = ['back', 'biceps'];
export const LEG_GROUPS: MuscleGroup[] = ['quads', 'hamstrings', 'glutes', 'adductors', 'calves'];

interface Rule {
  re: RegExp;
  primary: MuscleGroup;
  secondary?: MuscleGroup[];
}

// Order matters: the first matching rule wins.
const RULES: Rule[] = [
  { re: /elliptical|treadmill|cycling|bike|walking|running|rowing|stair ?master|stair ?climb|jump rope|cardio|эллипс|бег|велос|ходьба|скакалк/i, primary: 'cardio' },
  { re: /triceps|tricep|skull ?crusher|pushdown|french press|трицепс|французск/i, primary: 'triceps' },
  { re: /reverse fly|rear delt|face pull|задн.*дельт/i, primary: 'shoulders', secondary: ['back'] },
  { re: /lateral raise|front raise|shoulder press|overhead press|military|arnold|upright row|махи|жим.*(стоя|сидя|над головой)|плеч/i, primary: 'shoulders', secondary: ['triceps'] },
  { re: /leg curl|romanian|rdl|stiff[- ]?leg|good morning|hamstring|сгибани.*ног|румынск/i, primary: 'hamstrings', secondary: ['glutes'] },
  { re: /hip thrust|glute|abductor|kickback|ягодич|отведени/i, primary: 'glutes' },
  { re: /adductor|приведени/i, primary: 'adductors' },
  { re: /calf|calves|икр|носк/i, primary: 'calves' },
  { re: /squat|leg press|leg extension|lunge|hack|step ?up|pistol|присед|выпад|жим ногами|разгибани.*ног/i, primary: 'quads', secondary: ['glutes'] },
  { re: /deadlift|становая/i, primary: 'back', secondary: ['hamstrings', 'glutes'] },
  { re: /wrist|forearm|farmer|reverse curl|предплеч/i, primary: 'forearms' },
  { re: /curl|бицепс|сгибани.*рук/i, primary: 'biceps', secondary: ['forearms'] },
  { re: /bench press|chest press|chest fly|pec deck|push ?up|incline.*press|decline.*press|crossover|\bfly\b|flye|dip|грудь|грудн|отжиман|жим лёжа|жим лежа|бабочка|сведени/i, primary: 'chest', secondary: ['triceps', 'shoulders'] },
  { re: /pulldown|pull ?up|chin ?up|row|pullover|back extension|hyperextension|shrug|тяга|подтягив|гиперэкст|спин/i, primary: 'back', secondary: ['biceps'] },
  { re: /crunch|sit ?up|plank|leg raise|knee raise|russian twist|wood ?chop|ab wheel|\babs?\b|core|пресс|скручиван|планка/i, primary: 'abs' },
];

const cache = new Map<string, Rule | null>();

export function muscleOf(exercise: string): { primary: MuscleGroup; secondary: MuscleGroup[] } {
  let rule = cache.get(exercise);
  if (rule === undefined) {
    rule = RULES.find((r) => r.re.test(exercise)) ?? null;
    cache.set(exercise, rule);
  }
  return rule ? { primary: rule.primary, secondary: rule.secondary ?? [] } : { primary: 'other', secondary: [] };
}

export type MovementPattern = 'push' | 'pull' | 'legs' | 'core' | 'cardio' | 'other';

/** Movement pattern for push/pull balance (rear-delt work and curls count as pulling). */
export function movementOf(exercise: string): MovementPattern {
  const m = muscleOf(exercise).primary;
  if (m === 'cardio') return 'cardio';
  if (m === 'abs') return 'core';
  if (['quads', 'hamstrings', 'glutes', 'adductors', 'calves'].includes(m)) return 'legs';
  if (/reverse fly|rear delt|face pull|row|pulldown|pull ?up|chin ?up|pullover|shrug|deadlift|тяга|подтягив/i.test(exercise)) return 'pull';
  if (m === 'back' || m === 'biceps' || m === 'forearms') return 'pull';
  if (m === 'chest' || m === 'shoulders' || m === 'triceps') return 'push';
  return 'other';
}

/** Strips equipment suffixes: "Bench Press (Barbell)" → "Bench Press". */
export function exerciseBaseName(exercise: string): string {
  return exercise.replace(/\s*\(.*\)\s*$/, '').trim();
}
