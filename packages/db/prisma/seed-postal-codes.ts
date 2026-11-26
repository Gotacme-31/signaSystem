// Importa el catálogo nacional de códigos postales (SEPOMEX / Correos de
// México) a PostalCodeEntry. Catálogo de solo lectura, pensado para correrse
// una sola vez (o con --force para reimportar tras actualizar el CSV fuente).
//
// Fuente del CSV: packages/db/prisma/seed-data/postal-codes.csv, generado a
// partir del TXT oficial descargado de
// https://www.correosdemexico.gob.mx/SSLServicios/ConsultaCP/CodigoPostal_Exportar.aspx
//
// Uso: pnpm --filter @signa/db seed:postal-codes [-- --force]
import { PrismaClient } from "@prisma/client";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CSV_PATH = path.join(__dirname, "seed-data", "postal-codes.csv");
const BATCH_SIZE = 5000;

const prisma = new PrismaClient();

// Parser CSV mínimo (RFC 4180): hay colonias con comas en el nombre
// (ej. "Villas, Fracc.") que vienen entre comillas en el CSV generado.
function parseCsvLine(line: string): string[] {
  const values: string[] = [];
  let current = "";
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const char = line[i];
    if (inQuotes) {
      if (char === '"') {
        if (line[i + 1] === '"') {
          current += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        current += char;
      }
    } else if (char === '"') {
      inQuotes = true;
    } else if (char === ",") {
      values.push(current);
      current = "";
    } else {
      current += char;
    }
  }
  values.push(current);
  return values;
}

async function main() {
  if (!fs.existsSync(CSV_PATH)) {
    throw new Error(`No se encontró el CSV fuente en ${CSV_PATH}`);
  }

  const existing = await prisma.postalCodeEntry.count();
  const force = process.argv.includes("--force");
  if (existing > 0 && !force) {
    console.log(
      `PostalCodeEntry ya tiene ${existing} filas. No se reimporta (usa --force para reemplazar).`
    );
    return;
  }

  const raw = fs.readFileSync(CSV_PATH, "utf8");
  const lines = raw.split(/\r?\n/).filter((line) => line.trim().length > 0);
  const dataLines = lines.slice(1); // lines[0] es el header del CSV

  if (existing > 0) {
    await prisma.postalCodeEntry.deleteMany({});
  }

  let inserted = 0;
  for (let i = 0; i < dataLines.length; i += BATCH_SIZE) {
    const batch = dataLines.slice(i, i + BATCH_SIZE).map((line) => {
      const [zipCode, colonia, tipoAsentamiento, municipio, estadoNombre, ciudad] =
        parseCsvLine(line);
      return { zipCode, colonia, tipoAsentamiento, municipio, estadoNombre, ciudad };
    });
    await prisma.postalCodeEntry.createMany({ data: batch });
    inserted += batch.length;
    console.log(`Importadas ${inserted}/${dataLines.length} filas...`);
  }

  console.log(`Listo: ${inserted} filas de PostalCodeEntry importadas desde ${CSV_PATH}`);
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
