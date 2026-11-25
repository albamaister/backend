import express from 'express';
import cors from 'cors';
import { PrismaClient } from '@prisma/client';
import { GoogleGenerativeAI } from '@google/generative-ai'; // New import

const app = express();
const prisma = new PrismaClient();
const PORT = 3000;

app.use(cors());
app.use(express.json());

// Initialize Gemini with your API key
const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY as string);

// The app.get('/api/status', ...) handler remains unchanged here.

// New endpoint adapted for Gemini
app.post('/api/parse-maintenance', async (req, res) => {
  try {
    const { text } = req.body; 

    if (!text) {
      return res.status(400).json({ error: "Debes enviar un texto" });
    }

    // gemini-2.5-flash-lite is used because it is the fastest model.
    const model = genAI.getGenerativeModel({ 
        model: "gemini-3.5-flash-lite",
        generationConfig: { responseMimeType: "application/json" } // Require a JSON response.
    });

    const prompt = `Eres un asistente experto en mecánica automotriz. 
    Tu trabajo es extraer la información de mantenimiento del texto dictado por el usuario y devolverla ESTRICTAMENTE en un formato JSON válido.
    El JSON debe tener esta estructura:
    {
      "action": "string (ej. cambio, inspeccion, reparacion)",
      "part": "string (ej. aceite de motor, balatas, filtro de aire)",
      "mileage": "number (el kilometraje mencionado. Si no se menciona, devuelve null)"
    }
    Texto del usuario: "${text}"`;

    const result = await model.generateContent(prompt);
    const extractedData = JSON.parse(result.response.text());

    res.json({ success: true, data: extractedData });

  } catch (error) {
    console.error(error);
    res.status(500).json({ error: "Error procesando el texto con Gemini" });
  }
});


// Temporary helper for the MVP until real login is connected.
async function getOrCreateDefaultVehicle() {
  let user = await prisma.user.findUnique({
    where: { email: 'demo@garagelog.app' },
    include: { vehicles: true },
  });

  if (!user) {
    user = await prisma.user.create({
      data: {
        email: 'demo@garagelog.app',
        name: 'Conductor Demo',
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

  return user.vehicles[0];
}

// Read the actual maintenance history from Supabase.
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
    res.status(500).json({ error: 'Error obteniendo el historial' });
  }
});

// Save the confirmed record and update the odometer.
app.post('/api/maintenance', async (req, res) => {
  try {
    const { action, part, mileage } = req.body;

    if (!action || !part) {
      return res.status(400).json({ error: 'Los campos action y part son obligatorios' });
    }

    const vehicle = await getOrCreateDefaultVehicle();
    const parsedMileage =
      typeof mileage === 'number' && !Number.isNaN(mileage)
        ? Math.round(mileage)
        : vehicle.currentMileage;

    const record = await prisma.maintenanceRecord.create({
      data: {
        vehicleId: vehicle.id,
        action,
        part,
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
    res.status(500).json({ error: 'Error guardando el mantenimiento' });
  }
});

app.listen(PORT, () => {
  console.log(`🚀 Servidor backend corriendo en http://localhost:${PORT}`);
});