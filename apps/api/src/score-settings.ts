import type { LeavePenalty } from './training-policy';
import { taskExceptionPoints } from './task-policy';
import type { VolunteerPolicy } from './volunteer-policy';

// The original API and publication snapshots store the amount to subtract.
// The settings editor always works with the actual signed change instead.
function invert(pair: LeavePenalty): LeavePenalty {
  if (!pair || typeof pair !== 'object' || Array.isArray(pair) || Object.keys(pair).length !== 2
    || typeof pair.reserve !== 'number' || typeof pair.other !== 'number'
    || !Number.isFinite(pair.reserve) || !Number.isFinite(pair.other)) throw new Error('请为两类身份填写有效分值');
  return { reserve: -pair.reserve || 0, other: -pair.other || 0 };
}
function invertRows<T extends Record<string, LeavePenalty>>(rows: T): T {
  return Object.fromEntries(Object.entries(rows).map(([key, pair]) => [key, invert(pair)])) as T;
}

export function scoreSections(p: VolunteerPolicy) {
  const { specialLeavePenalty, ...schedule } = p.trainingDefaults;
  const { WEEKDAY_LEAVE, WEEKEND_LEAVE, SICK_LEAVE, ...incidents } = p.penalties;
  return {
    distribution: { baseScore: p.baseScore, fullHours: p.fullHours, decimals: p.decimals, capAtFullHours: p.capAtFullHours },
    colleges: p.colleges,
    identity: { coefficients: p.coefficients, fixedHours: p.fixedHours },
    training: { ...p.normalTrainingScores, SPECIAL: p.specialTrainingReward },
    tasks: { normal: p.taskRewards, exception: p.taskExceptions ?? {
      LARGE: taskExceptionPoints({ points: p.taskRewards.LARGE }), SMALL: taskExceptionPoints({ points: p.taskRewards.SMALL }),
    } },
    leave: invertRows({ WEEKDAY_LEAVE, WEEKEND_LEAVE, SPECIAL_LEAVE: specialLeavePenalty, SICK_LEAVE }),
    incidents: invertRows(incidents),
    manual: { scores: p.manualScores, factors: p.achievementFactors },
    schedule,
  };
}
type Sections = ReturnType<typeof scoreSections>;

// Each save replaces only the submitted section. Training defaults may submit
// the schedule together with the same leave section shown in the policy page.
export function mergeScoreSections(previous: VolunteerPolicy, changes: Record<string, unknown>): VolunteerPolicy {
  const baseline = scoreSections(previous);
  const keys = Object.keys(changes);
  if (keys.length !== 1 && !(keys.length === 2 && keys.includes('schedule') && keys.includes('leave'))) {
    throw new Error('请逐项保存设置');
  }
  for (const key of keys) {
    const item = changes[key];
    if (!Object.hasOwn(baseline, key) || !item || typeof item !== 'object' || Array.isArray(item)) throw new Error('设置分类无效');
    if (key === 'schedule') {
      if (Object.hasOwn(item,'specialLeavePenalty')) throw new Error('请通过请假分值设置保存');
    } else {
      const expected = Object.keys(baseline[key as keyof Sections]);
      if (Object.keys(item).length !== expected.length || expected.some(field => !Object.hasOwn(item,field))) {
        throw new Error('设置项缺失或包含未知字段');
      }
    }
  }
  const patch = changes as Partial<Sections>;
  const next = { ...previous };
  if (patch.distribution) Object.assign(next, patch.distribution);
  if (patch.colleges) next.colleges = patch.colleges;
  if (patch.identity) Object.assign(next, patch.identity);
  if (patch.training) {
    const { SPECIAL, ...regular } = patch.training;
    next.specialTrainingReward = SPECIAL;
    next.normalTrainingScores = regular;
  }
  if (patch.tasks) {
    next.taskRewards = patch.tasks.normal;
    next.taskExceptions = patch.tasks.exception;
  }
  if (patch.schedule) next.trainingDefaults = { ...patch.schedule, specialLeavePenalty: previous.trainingDefaults.specialLeavePenalty };
  if (patch.leave) {
    const { SPECIAL_LEAVE, ...rest } = invertRows(patch.leave);
    next.trainingDefaults = { ...next.trainingDefaults, specialLeavePenalty: SPECIAL_LEAVE };
    next.penalties = { ...next.penalties, ...rest };
  }
  if (patch.incidents) next.penalties = { ...next.penalties, ...invertRows(patch.incidents) };
  if (patch.manual) {
    next.manualScores = patch.manual.scores;
    next.achievementFactors = patch.manual.factors;
  }
  return next;
}
