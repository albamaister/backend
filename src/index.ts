import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import { PrismaClient } from '@prisma/client';
import { GoogleGenerativeAI } from '@google/generative-ai';
import {
  CANONICAL_PARTS,
  computeServiceAlerts,
  ensureDefaultIntervals,
  normalizePart,
} from './services/intervalEngine';

const app = express();
const prisma = new PrismaClient();
const PORT = 3000;
const GEMINI_MODEL = 'gemini-3.5-flash-lite'; // Keep the model that already works

app.use(cors());
app.use(express.json());

const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY as string);

// 1. Check the API status and Supabase connection
app.get('/api/status', async (req, res) => {
  try {
    const userCount = await prisma.user.count();
    res.json({
      message: '¡API y Base de Datos conectadas con éxito!',
      usuariosRegistrados: userCount,
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Error en la conexión con la base de datos' });
  }
});

// 2. Extract the action, standardized part, and mileage with Gemini
app.post('/api/parse-maintenance', async (req, res) => {
  try {
    const { text } = req.body;

    if (!text) {
      return res.status(400).json({ error: 'Please provide text to parse.' });
    }

    const model = genAI.getGenerativeModel({
      model: GEMINI_MODEL,
      generationConfig: { responseMimeType: 'application/json' },
    });

    const prompt = `You are an expert automotive maintenance assistant.
Extract the maintenance details from the user's spoken input. The input may be in English or Spanish.
Return "action" in lowercase English (for example: change, inspection, repair, rotation, replacement), even when the input is in Spanish.
If "part" matches one of these canonical names, return the exact lowercase English canonical name:
${CANONICAL_PARTS.join(', ')}
If "part" does NOT match any canonical name above, keep "part" in lowercase in the same language as the user's input.

Return only valid JSON with this structure:
{
  "action": "string (lowercase English: change, inspection, repair, rotation, replacement)",
  "part": "string (exact canonical name if matched, otherwise in the user's language)",
  "mileage": "number or null if not mentioned"
}
User's spoken input: """${text}"""`;

    const result = await model.generateContent(prompt);
    const extractedData = JSON.parse(result.response.text());

    if (typeof extractedData.part === 'string') {
      extractedData.part = normalizePart(extractedData.part);
    }

    res.json({ success: true, data: extractedData });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Failed to process the maintenance text.' });
  }
});

// Temporary helper for the MVP while we connect the real login
async function getOrCreateDefaultVehicle() {
  let user = await prisma.user.findUnique({
    where: { email: 'demo@garagelog.app' },
    include: { vehicles: true },
  });

  if (!user) {
    user = await prisma.user.create({
      data: {
        email: 'demo@garagelog.app',
        name: 'Demo Driver',
        vehicles: {
          create: {
            make: 'Toyota',
            model: 'RAV4',
            year: 2021,
            currentMileage: 49500,
          },
        },
      },
      include: { vehicles: true },
    });
  }

  if (user.vehicles.length === 0) {
    return prisma.vehicle.create({
      data: {
        userId: user.id,
        make: 'Toyota',
        model: 'RAV4',
        year: 2021,
        currentMileage: 49500,
      },
    });
  }

  return user.vehicles[0];
}

// 3. Read the vehicle, maintenance history, intervals, and calculated alerts
app.get('/api/maintenance', async (req, res) => {
  try {
    const vehicle = await getOrCreateDefaultVehicle();
    const [records, intervals] = await Promise.all([
      prisma.maintenanceRecord.findMany({
        where: { vehicleId: vehicle.id },
        orderBy: { date: 'desc' },
      }),
      ensureDefaultIntervals(prisma, vehicle.id),
    ]);

    const alerts = computeServiceAlerts(vehicle, records, intervals);
    const nextAlert = alerts[0] ?? null;

    res.json({
      success: true,
      vehicle,
      data: records,
      intervals,
      alerts,
      nextAlert,
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Failed to retrieve maintenance history.' });
  }
});

// 4. Save the confirmed record and update the vehicle odometer
app.post('/api/maintenance', async (req, res) => {
  try {
    const { action, part, mileage } = req.body;

    if (!action || !part) {
      return res
        .status(400)
        .json({ error: 'The action and part fields are required.' });
    }

    const vehicle = await getOrCreateDefaultVehicle();
    const numericMileage =
      mileage !== null && mileage !== undefined && mileage !== ''
        ? Number(mileage)
        : NaN;
    const parsedMileage = !Number.isNaN(numericMileage)
      ? Math.round(numericMileage)
      : vehicle.currentMileage;

    const normalizedPart = normalizePart(String(part));

    const record = await prisma.maintenanceRecord.create({
      data: {
        vehicleId: vehicle.id,
        action: String(action).trim(),
        part: normalizedPart,
        mileage: parsedMileage,
        isAiGenerated: true,
      },
    });

    if (parsedMileage > vehicle.currentMileage) {
      await prisma.vehicle.update({
        where: { id: vehicle.id },
        data: { currentMileage: parsedMileage },
      });
    }

    res.status(201).json({ success: true, data: record });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Failed to save the maintenance record.' });
  }
});

// 5. Create or customize a maintenance interval per part
app.put('/api/intervals', async (req, res) => {
  try {
    const { part, mileageInterval, monthsInterval } = req.body;

    const parsedMiles = Number(mileageInterval);
    const parsedMonths = Number(monthsInterval);

    if (
      !part ||
      Number.isNaN(parsedMiles) ||
      parsedMiles <= 0 ||
      Number.isNaN(parsedMonths) ||
      parsedMonths <= 0
    ) {
      return res.status(400).json({
        error: 'Valid part, mileageInterval (>0), and monthsInterval (>0) are required.',
      });
    }

    const vehicle = await getOrCreateDefaultVehicle();
    const normalizedPart = normalizePart(String(part));

    const interval = await prisma.serviceInterval.upsert({
      where: {
        vehicleId_part: {
          vehicleId: vehicle.id,
          part: normalizedPart,
        },
      },
      update: {
        mileageInterval: Math.round(parsedMiles),
        monthsInterval: Math.round(parsedMonths),
      },
      create: {
        vehicleId: vehicle.id,
        part: normalizedPart,
        mileageInterval: Math.round(parsedMiles),
        monthsInterval: Math.round(parsedMonths),
      },
    });

    res.json({ success: true, data: interval });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Failed to save service interval.' });
  }
});

// 6. Update the current odometer manually (recalculates alerts immediately)
app.patch('/api/vehicle/mileage', async (req, res) => {
  try {
    const { currentMileage } = req.body;
    const parsedMileage = Number(currentMileage);

    if (Number.isNaN(parsedMileage) || parsedMileage < 0) {
      return res
        .status(400)
        .json({ error: 'A valid non-negative currentMileage is required.' });
    }

    const vehicle = await getOrCreateDefaultVehicle();
    const updatedVehicle = await prisma.vehicle.update({
      where: { id: vehicle.id },
      data: { currentMileage: Math.round(parsedMileage) },
    });

    const [records, intervals] = await Promise.all([
      prisma.maintenanceRecord.findMany({
        where: { vehicleId: updatedVehicle.id },
        orderBy: { date: 'desc' },
      }),
      ensureDefaultIntervals(prisma, updatedVehicle.id),
    ]);

    const alerts = computeServiceAlerts(updatedVehicle, records, intervals);

    res.json({
      success: true,
      vehicle: updatedVehicle,
      alerts,
      nextAlert: alerts[0] ?? null,
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Failed to update vehicle mileage.' });
  }
});

app.listen(PORT, '0.0.0.0', () => {
  console.log(`🚀 Backend server running at http://0.0.0.0:${PORT}`);
});