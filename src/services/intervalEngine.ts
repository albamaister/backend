import {
  PrismaClient,
  Vehicle,
  MaintenanceRecord,
  ServiceInterval,
} from '@prisma/client';

export type DistanceUnit = 'mi' | 'km';

export interface DefaultIntervalRule {
  part: string;
  mileageInterval: number;
  monthsInterval: number;
}

export const DEFAULT_SERVICE_INTERVALS_MI: DefaultIntervalRule[] = [
  { part: 'engine oil', mileageInterval: 5000, monthsInterval: 6 },
  { part: 'oil filter', mileageInterval: 5000, monthsInterval: 6 },
  { part: 'tire rotation', mileageInterval: 6000, monthsInterval: 6 },
  { part: 'air filter', mileageInterval: 15000, monthsInterval: 12 },
  { part: 'cabin air filter', mileageInterval: 15000, monthsInterval: 12 },
  { part: 'wiper blades', mileageInterval: 15000, monthsInterval: 12 },
  { part: 'brake fluid', mileageInterval: 30000, monthsInterval: 24 },
  { part: 'brake pads', mileageInterval: 40000, monthsInterval: 36 },
  { part: 'battery', mileageInterval: 50000, monthsInterval: 48 },
  { part: 'tires', mileageInterval: 50000, monthsInterval: 60 },
  { part: 'transmission fluid', mileageInterval: 60000, monthsInterval: 60 },
  { part: 'coolant', mileageInterval: 60000, monthsInterval: 60 },
  { part: 'spark plugs', mileageInterval: 60000, monthsInterval: 60 },
];

export const DEFAULT_SERVICE_INTERVALS_KM: DefaultIntervalRule[] = [
  { part: 'engine oil', mileageInterval: 8000, monthsInterval: 6 },
  { part: 'oil filter', mileageInterval: 8000, monthsInterval: 6 },
  { part: 'tire rotation', mileageInterval: 10000, monthsInterval: 6 },
  { part: 'air filter', mileageInterval: 24000, monthsInterval: 12 },
  { part: 'cabin air filter', mileageInterval: 24000, monthsInterval: 12 },
  { part: 'wiper blades', mileageInterval: 24000, monthsInterval: 12 },
  { part: 'brake fluid', mileageInterval: 48000, monthsInterval: 24 },
  { part: 'brake pads', mileageInterval: 64500, monthsInterval: 36 },
  { part: 'battery', mileageInterval: 80000, monthsInterval: 48 },
  { part: 'tires', mileageInterval: 80000, monthsInterval: 60 },
  { part: 'transmission fluid', mileageInterval: 96500, monthsInterval: 60 },
  { part: 'coolant', mileageInterval: 96500, monthsInterval: 60 },
  { part: 'spark plugs', mileageInterval: 96500, monthsInterval: 60 },
];

export const CANONICAL_PARTS = DEFAULT_SERVICE_INTERVALS_MI.map(i => i.part);

// Fallback aliases for manual user edits or minor LLM variations
const PART_ALIASES: Record<string, string> = {
  oil: 'engine oil',
  'motor oil': 'engine oil',
  'engine oil change': 'engine oil',
  aceite: 'engine oil',
  'aceite de motor': 'engine oil',
  brakes: 'brake pads',
  'front brake pads': 'brake pads',
  'rear brake pads': 'brake pads',
  'pastillas de freno': 'brake pads',
  balatas: 'brake pads',
  'engine air filter': 'air filter',
  'filtro de aire': 'air filter',
  'cabin filter': 'cabin air filter',
  'filtro de cabina': 'cabin air filter',
  tyres: 'tires',
  llantas: 'tires',
  neumaticos: 'tires',
  bateria: 'battery',
  bujias: 'spark plugs',
  anticongelante: 'coolant',
  limpiaparabrisas: 'wiper blades',
};

const KM_PER_MILE = 1.60934;
const DUE_SOON_DAYS_THRESHOLD = 30;
const MS_PER_DAY = 1000 * 60 * 60 * 24;

export function normalizeUnit(unit?: string | null): DistanceUnit {
  return unit === 'km' ? 'km' : 'mi';
}

export function convertDistance(
  value: number,
  from: DistanceUnit,
  to: DistanceUnit
): number {
  if (from === to) return value;
  return from === 'mi'
    ? Math.round(value * KM_PER_MILE)
    : Math.round(value / KM_PER_MILE);
}

// Round converted service intervals to the nearest 500 for clean display
export function convertIntervalDistance(
  value: number,
  from: DistanceUnit,
  to: DistanceUnit
): number {
  if (from === to) return value;
  const raw = from === 'mi' ? value * KM_PER_MILE : value / KM_PER_MILE;
  return Math.max(500, Math.round(raw / 500) * 500);
}

export function normalizePart(rawPart: string): string {
  const cleaned = rawPart.trim().toLowerCase().replace(/\s+/g, ' ');
  return PART_ALIASES[cleaned] ?? cleaned;
}

export type AlertStatus = 'overdue' | 'due_soon' | 'ok' | 'untracked';
export type AlertTrigger = 'mileage' | 'time' | 'none';

export interface ServiceAlert {
  intervalId: string;
  part: string;
  mileageInterval: number;
  monthsInterval: number;
  status: AlertStatus;
  trigger: AlertTrigger;
  progress: number;
  lastServiceDate: string | null;
  lastServiceMileage: number | null;
  nextDueMileage: number | null;
  milesRemaining: number | null;
  nextDueDate: string | null;
  daysRemaining: number | null;
}

function addMonths(date: Date, months: number): Date {
  const result = new Date(date.getTime());
  const targetMonth = result.getMonth() + months;
  result.setMonth(targetMonth);
  if (result.getMonth() !== ((targetMonth % 12) + 12) % 12) {
    result.setDate(0);
  }
  return result;
}

export async function ensureDefaultIntervals(
  prisma: PrismaClient,
  vehicleId: string,
  unit: DistanceUnit = 'mi'
): Promise<ServiceInterval[]> {
  const existing = await prisma.serviceInterval.findMany({
    where: { vehicleId },
  });

  if (existing.length > 0) {
    return existing;
  }

  const defaults =
    unit === 'km' ? DEFAULT_SERVICE_INTERVALS_KM : DEFAULT_SERVICE_INTERVALS_MI;

  await prisma.serviceInterval.createMany({
    data: defaults.map(rule => ({
      vehicleId,
      part: rule.part,
      mileageInterval: rule.mileageInterval,
      monthsInterval: rule.monthsInterval,
    })),
    skipDuplicates: true,
  });

  return prisma.serviceInterval.findMany({
    where: { vehicleId },
  });
}

const STATUS_PRIORITY: Record<AlertStatus, number> = {
  overdue: 0,
  due_soon: 1,
  ok: 2,
  untracked: 3,
};

export function computeServiceAlerts(
  vehicle: Vehicle,
  records: MaintenanceRecord[],
  intervals: ServiceInterval[],
  now: Date = new Date()
): ServiceAlert[] {
  const unit = normalizeUnit(vehicle.distanceUnit);

  // Index the most recent maintenance record per normalized part (tie-break by mileage)
  const latestByPart = new Map<string, MaintenanceRecord>();

  for (const record of records) {
    const key = normalizePart(record.part);
    const current = latestByPart.get(key);
    const isNewer =
      !current ||
      record.date.getTime() > current.date.getTime() ||
      (record.date.getTime() === current.date.getTime() &&
        record.mileage > current.mileage);

    if (isNewer) {
      latestByPart.set(key, record);
    }
  }

  const alerts: ServiceAlert[] = intervals.map(interval => {
    const normalizedIntervalPart = normalizePart(interval.part);
    const lastRecord = latestByPart.get(normalizedIntervalPart);

    if (!lastRecord) {
      return {
        intervalId: interval.id,
        part: interval.part,
        mileageInterval: interval.mileageInterval,
        monthsInterval: interval.monthsInterval,
        status: 'untracked',
        trigger: 'none',
        progress: 0,
        lastServiceDate: null,
        lastServiceMileage: null,
        nextDueMileage: null,
        milesRemaining: null,
        nextDueDate: null,
        daysRemaining: null,
      };
    }

    // Distance-based evaluation
    const nextDueMileage = lastRecord.mileage + interval.mileageInterval;
    const distanceUsed = Math.max(0, vehicle.currentMileage - lastRecord.mileage);
    const milesRemaining = nextDueMileage - vehicle.currentMileage;
    const mileageRatio =
      interval.mileageInterval > 0 ? distanceUsed / interval.mileageInterval : 0;

    // Time-based evaluation
    const nextDueDate = addMonths(lastRecord.date, interval.monthsInterval);
    const totalWindowMs = Math.max(1, nextDueDate.getTime() - lastRecord.date.getTime());
    const elapsedMs = Math.max(0, now.getTime() - lastRecord.date.getTime());
    const daysRemaining = Math.ceil((nextDueDate.getTime() - now.getTime()) / MS_PER_DAY);
    const timeRatio = elapsedMs / totalWindowMs;

    // Due-soon threshold: 15% of distance interval (min 500 mi / 800 km) or 30 days
    const minDueSoon = unit === 'km' ? 800 : 500;
    const dueSoonMileageThreshold = Math.max(
      minDueSoon,
      Math.round(interval.mileageInterval * 0.15)
    );

    const overdueByDistance = milesRemaining <= 0;
    const overdueByTime = daysRemaining <= 0;
    const dueSoonByDistance = milesRemaining <= dueSoonMileageThreshold;
    const dueSoonByTime = daysRemaining <= DUE_SOON_DAYS_THRESHOLD;

    let status: AlertStatus = 'ok';
    let trigger: AlertTrigger;

    if (overdueByDistance || overdueByTime) {
      status = 'overdue';
      if (overdueByDistance && !overdueByTime) {
        trigger = 'mileage';
      } else if (overdueByTime && !overdueByDistance) {
        trigger = 'time';
      } else {
        trigger = mileageRatio >= timeRatio ? 'mileage' : 'time';
      }
    } else if (dueSoonByDistance || dueSoonByTime) {
      status = 'due_soon';
      if (dueSoonByDistance && !dueSoonByTime) {
        trigger = 'mileage';
      } else if (dueSoonByTime && !dueSoonByDistance) {
        trigger = 'time';
      } else {
        trigger = mileageRatio >= timeRatio ? 'mileage' : 'time';
      }
    } else {
      // Prefer distance display on freshly logged records before meaningful time passes
      if (mileageRatio === 0 && timeRatio < 0.1) {
        trigger = 'mileage';
      } else {
        trigger = mileageRatio >= timeRatio ? 'mileage' : 'time';
      }
    }

    const progress = Math.round(Math.max(mileageRatio, timeRatio) * 100);

    return {
      intervalId: interval.id,
      part: interval.part,
      mileageInterval: interval.mileageInterval,
      monthsInterval: interval.monthsInterval,
      status,
      trigger,
      progress,
      lastServiceDate: lastRecord.date.toISOString(),
      lastServiceMileage: lastRecord.mileage,
      nextDueMileage,
      milesRemaining,
      nextDueDate: nextDueDate.toISOString(),
      daysRemaining,
    };
  });

  // Sort by bucket:
  // - overdue / due_soon: highest % of its own safety interval first
  // - ok: soonest calendar due date first (no artificial mi/day estimation)
  // - untracked: shortest interval first
  return alerts.sort((a, b) => {
    const priorityDiff = STATUS_PRIORITY[a.status] - STATUS_PRIORITY[b.status];
    if (priorityDiff !== 0) return priorityDiff;

    if (a.status === 'overdue' || a.status === 'due_soon') {
      if (b.progress !== a.progress) return b.progress - a.progress;
      return (
        (a.daysRemaining ?? Number.POSITIVE_INFINITY) -
        (b.daysRemaining ?? Number.POSITIVE_INFINITY)
      );
    }

    if (a.status === 'ok') {
      const daysDiff =
        (a.daysRemaining ?? Number.POSITIVE_INFINITY) -
        (b.daysRemaining ?? Number.POSITIVE_INFINITY);
      if (daysDiff !== 0) return daysDiff;
      return (
        (a.milesRemaining ?? Number.POSITIVE_INFINITY) -
        (b.milesRemaining ?? Number.POSITIVE_INFINITY)
      );
    }

    if (a.monthsInterval !== b.monthsInterval) {
      return a.monthsInterval - b.monthsInterval;
    }
    return a.mileageInterval - b.mileageInterval;
  });
}