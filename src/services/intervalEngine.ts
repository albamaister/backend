import {
  PrismaClient,
  Vehicle,
  MaintenanceRecord,
  ServiceInterval,
} from '@prisma/client';

export interface DefaultIntervalRule {
  part: string;
  mileageInterval: number;
  monthsInterval: number;
}

export const DEFAULT_SERVICE_INTERVALS: DefaultIntervalRule[] = [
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

export const CANONICAL_PARTS = DEFAULT_SERVICE_INTERVALS.map(i => i.part);

// Mapping for common synonyms that Gemini or the user might enter
const PART_ALIASES: Record<string, string> = {
  oil: 'engine oil',
  'motor oil': 'engine oil',
  'engine oil change': 'engine oil',
  'aceite': 'engine oil',
  'aceite de motor': 'engine oil',
  'brakes': 'brake pads',
  'front brake pads': 'brake pads',
  'rear brake pads': 'brake pads',
  'pastillas de freno': 'brake pads',
  'balatas': 'brake pads',
  'engine air filter': 'air filter',
  'filtro de aire': 'air filter',
  'cabin filter': 'cabin air filter',
  'filtro de cabina': 'cabin air filter',
  'tyres': 'tires',
  'llantas': 'tires',
  'neumaticos': 'tires',
  'bateria': 'battery',
  'bujias': 'spark plugs',
  'anticongelante': 'coolant',
  'limpiaparabrisas': 'wiper blades',
};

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
  progress: number; // 0 to 100+ (percentage consumed for the closest criterion)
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

const MS_PER_DAY = 1000 * 60 * 60 * 24;

export async function ensureDefaultIntervals(
  prisma: PrismaClient,
  vehicleId: string
): Promise<ServiceInterval[]> {
  const existing = await prisma.serviceInterval.findMany({
    where: { vehicleId },
  });

  if (existing.length > 0) {
    return existing;
  }

  await prisma.serviceInterval.createMany({
    data: DEFAULT_SERVICE_INTERVALS.map(rule => ({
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
  // Index the latest record for each normalized part
  const latestByPart = new Map<string, MaintenanceRecord>();

  for (const record of records) {
    const key = normalizePart(record.part);
    const current = latestByPart.get(key);
    if (!current || record.date > current.date || record.mileage > current.mileage) {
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

    // Mileage calculation
    const nextDueMileage = lastRecord.mileage + interval.mileageInterval;
    const milesUsed = Math.max(0, vehicle.currentMileage - lastRecord.mileage);
    const milesRemaining = nextDueMileage - vehicle.currentMileage;
    const mileageRatio =
      interval.mileageInterval > 0 ? milesUsed / interval.mileageInterval : 0;

    // Time calculation
    const nextDueDate = addMonths(lastRecord.date, interval.monthsInterval);
    const totalWindowMs = Math.max(1, nextDueDate.getTime() - lastRecord.date.getTime());
    const elapsedMs = Math.max(0, now.getTime() - lastRecord.date.getTime());
    const daysRemaining = Math.ceil((nextDueDate.getTime() - now.getTime()) / MS_PER_DAY);
    const timeRatio = elapsedMs / totalWindowMs;

    const trigger: AlertTrigger = mileageRatio >= timeRatio ? 'mileage' : 'time';
    const progress = Math.round(Math.max(mileageRatio, timeRatio) * 100);

    // "Due soon" threshold: 15% of the interval (minimum 500 mi) or 30 days
    const dueSoonMileageThreshold = Math.max(
      500,
      Math.round(interval.mileageInterval * 0.15)
    );

    let status: AlertStatus = 'ok';
    if (milesRemaining <= 0 || daysRemaining <= 0) {
      status = 'overdue';
    } else if (milesRemaining <= dueSoonMileageThreshold || daysRemaining <= 30) {
      status = 'due_soon';
    }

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

  // Sort: overdue -> due soon -> on track (by highest progress) -> no history
  return alerts.sort((a, b) => {
    const priorityDiff = STATUS_PRIORITY[a.status] - STATUS_PRIORITY[b.status];
    if (priorityDiff !== 0) return priorityDiff;
    if (a.status !== 'untracked' && b.status !== 'untracked') {
      return b.progress - a.progress;
    }
    return a.mileageInterval - b.mileageInterval;
  });
}