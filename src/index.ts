import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import { PrismaClient } from '@prisma/client';
import { GoogleGenerativeAI } from '@google/generative-ai';

const app = express();
const prisma = new PrismaClient();
const PORT = 3000;
const GEMINI_MODEL = 'gemini-3.5-flash-lite'; // Change this if your account uses another alias (e.g., gemini-2.5-flash-lite)

app.use(cors());
app.use(express.json());

// Initialize Gemini with the API key from .env
const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY as string);

// 1. Check the API status and Supabase connection
app.get('/api/status', async (req, res) => {
  try {
    const userCount = await prisma.user.count();
    res.json({
      message: 'API and database connected successfully!',
      registeredUsers: userCount,
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Database connection error' });
  }
});

// 2. Extract the action, part, and mileage from the dictation with Gemini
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
Return the action and part values in English, even when the input is in Spanish.
Return only valid JSON with this structure:
{
  "action": "string (for example: oil change, inspection, repair)",
  "part": "string (for example: engine oil, brake pads, air filter)",
  "mileage": "number or null if not mentioned"
}
User's spoken input: """${text}"""`;

    const result = await model.generateContent(prompt);
    const extractedData = JSON.parse(result.response.text());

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

// 3. Read the real maintenance history from Supabase
app.get('/api/maintenance', async (req, res) => {
  try {
    const vehicle = await getOrCreateDefaultVehicle();
    const records = await prisma.maintenanceRecord.findMany({
      where: { vehicleId: vehicle.id },
      orderBy: { date: 'desc' },
    });

    res.json({ success: true, vehicle, data: records });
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
      return res.status(400).json({ error: 'The action and part fields are required.' });
    }

    const vehicle = await getOrCreateDefaultVehicle();
    const numericMileage =
      mileage !== null && mileage !== undefined && mileage !== ''
        ? Number(mileage)
        : NaN;
    const parsedMileage = !Number.isNaN(numericMileage)
      ? Math.round(numericMileage)
      : vehicle.currentMileage;

    const record = await prisma.maintenanceRecord.create({
      data: {
        vehicleId: vehicle.id,
        action: String(action).trim(),
        part: String(part).trim(),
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

app.listen(PORT, '0.0.0.0', () => {
  console.log(`Backend server running at http://0.0.0.0:${PORT}`);
});