import { test } from "node:test";
import assert from "node:assert/strict";
import { strFromU8, unzipSync } from "fflate";
import {
  mileageReport,
  monthlyMileageReport,
  type MileageTrip,
} from "../src/mileage-report.js";

const trip = {
  driverId: "driver-a",
  truckId: "truck-a",
  driver: { user: { name: "Chofer / de prueba" } },
  truck: { plate: "QA001ZZ" },
  departureAt: new Date("2026-09-01T02:45:00Z"),
  arrivalAt: new Date("2026-09-01T05:30:00Z"),
  origin: "=1+2",
  destination: "Destino",
  startKm: 1200,
  manualDistanceKm: null,
  endKm: 1372,
  controlCount: 0,
  km100: 0,
} satisfies MileageTrip;

function numericCell(sheet: string, address: string) {
  const match = new RegExp(
    `<c r="${address}"(?![^>]* t="s")[^>]*><v>([^<]+)</v>`,
  ).exec(sheet);
  assert.ok(match, `Se esperaba un número en ${address}`);
  return Number(match[1]);
}

function sharedStringValues(xml: string) {
  return [...xml.matchAll(/<si><t[^>]*>([\s\S]*?)<\/t><\/si>/g)].map(
    (match) => match[1],
  );
}

test("el CUIL opcional se imprime como texto en el encabezado de ambas planillas", async () => {
  for (const report of [mileageReport, monthlyMileageReport]) {
    const files = unzipSync(
      await report([
        { ...trip, driver: { ...trip.driver, cuil: "20123456786" } },
      ]),
    );
    assert.match(strFromU8(files["xl/sharedStrings.xml"]), /20-12345678-6/);
    const blank = unzipSync(
      await report([{ ...trip, driver: { ...trip.driver, cuil: null } }]),
    );
    assert.match(strFromU8(blank["xl/sharedStrings.xml"]), /CUIL:/);
    assert.doesNotMatch(
      strFromU8(blank["xl/sharedStrings.xml"]),
      /20-12345678-6|undefined|>null</,
    );
  }
});

test("ambas fichas separan los 374 km de un viaje en comunes y al 100 %", async () => {
  const route = {
    ...trip,
    origin: "Rafaela",
    destination: "Reconquista",
    endKm: trip.startKm + 374,
  };
  for (const report of [mileageReport, monthlyMileageReport]) {
    const files = unzipSync(
      await report([374, 100, 0].map((km100) => ({ ...route, km100 }))),
    );
    const sheet = strFromU8(files["xl/worksheets/sheet1.xml"]);
    const strings = strFromU8(files["xl/sharedStrings.xml"]);
    assert.match(strings, /Km\s+comunes\s+4\.2\.3/i);
    assert.match(strings, /Km\s+al 100\s*%\s+4\.2\.3/i);
    assert.doesNotMatch(strings, /reparto pendiente/i);
    assert.deepEqual(
      [5, 6, 7].map((row) => numericCell(sheet, `G${row}`)),
      [0, 274, 374],
    );
    assert.deepEqual(
      [5, 6, 7].map((row) => numericCell(sheet, `H${row}`)),
      [374, 100, 0],
    );
    const last = report === mileageReport ? 28 : 7;
    for (const column of ["G", "H"]) {
      const range = `${column}5:${column}${last}`;
      const formula = new RegExp(
        `<c r="${column}${last + 1}"[^>]*><f>([^<]+)</f>`,
      ).exec(sheet)?.[1];
      assert.ok(formula);
      assert.ok(formula.includes(`COUNT(${range})=COUNT(A5:A${last})`));
      assert.ok(formula.includes(`SUM(${range})`));
    }
  }
});

test("ambas fichas identifican en la fila los viajes históricos y provisionales y dejan pendientes sus totales", async () => {
  const context = JSON.stringify({
    schemaVersion: 1,
    mode: "PENDING",
    calendarToken: "a".repeat(64),
    missingYears: [2026],
    intervals: [],
    suggestedKm: null,
  });
  for (const report of [mileageReport, monthlyMileageReport]) {
    const files = unzipSync(
      await report([
        { ...trip, km100: 80 },
        { ...trip, km100: null },
        {
          ...trip,
          endKm: trip.startKm + 374,
          km100: 35,
          km100Context: context,
        },
      ]),
    );
    const sheet = strFromU8(files["xl/worksheets/sheet1.xml"]);
    const strings = sharedStringValues(
      strFromU8(files["xl/sharedStrings.xml"]),
    );
    const noteColumn = report === mileageReport ? "M" : "N";
    for (const [row, distance] of [
      [6, 172],
      [7, 374],
    ]) {
      for (const column of ["G", "H"]) {
        assert.match(sheet, new RegExp(`<c r="${column}${row}"[^>]*/>`));
      }
      const noteIndex = strings.indexOf(
        `${distance} km recorridos · reparto pendiente`,
      );
      assert.notEqual(noteIndex, -1);
      assert.match(
        sheet,
        new RegExp(`<c r="${noteColumn}${row}"[^>]* t="s"><v>${noteIndex}</v>`),
      );
    }
    assert.match(sheet, /COUNT\(G5:G\d+\)=COUNT\(A5:A\d+\)/);
    assert.match(sheet, /COUNT\(H5:H\d+\)=COUNT\(A5:A\d+\)/);
  }
});

test("la planilla usa fechas y horas argentinas y conserva cero, faltantes y texto literal", async () => {
  const files = unzipSync(
    await mileageReport([trip, { ...trip, controlCount: null }]),
  );
  const strings = strFromU8(files["xl/sharedStrings.xml"]);
  const sheet = strFromU8(files["xl/worksheets/sheet1.xml"]);
  assert.match(strings, /Control de\nDescarga/);
  assert.match(strings, /=1\+2/);
  assert.match(sheet, /<c r="C5"[^>]* t="s">/);
  assert.match(sheet, /<c r="G5"[^>]*><v>172<\/v>/);
  assert.match(sheet, /<c r="J5"[^>]*><v>0<\/v>/);
  assert.match(sheet, /<c r="J6"[^>]*\/>/);
  assert.match(sheet, /<c r="H5"[^>]*><v>0<\/v>/);
  for (const letter of ["I", "K", "L"])
    assert.match(sheet, new RegExp('<c r="' + letter + '5"[^>]*\\/>'));
  const excelEpoch = Date.UTC(1899, 11, 30);
  assert.equal(
    numericCell(sheet, "A5"),
    (Date.UTC(2026, 7, 31) - excelEpoch) / 86_400_000,
  );
  assert.equal(numericCell(sheet, "B5"), (23 * 60 + 45) / 1440);
  assert.equal(
    numericCell(sheet, "D5"),
    (Date.UTC(2026, 8, 1) - excelEpoch) / 86_400_000,
  );
  assert.equal(numericCell(sheet, "E5"), (2 * 60 + 30) / 1440);
  assert.match(sheet, /COUNT\(J5:J28\)=COUNT\(A5:A28\)/);
  assert.match(sheet, /fitToPage="1"/);
  assert.match(
    sheet,
    /paperSize="1" orientation="landscape" fitToWidth="1" fitToHeight="1"/,
  );
});

test("cada folio conserva un chofer, un mes y una patente incluso con más de 24 viajes", async () => {
  const rows = Array.from({ length: 25 }, (_, i) => ({
    ...trip,
    controlCount: i,
  }));
  rows.push(
    {
      ...trip,
      truckId: "truck-b",
      truck: { plate: "QA002ZZ" },
      controlCount: 26,
    },
    { ...trip, driverId: "driver-b", controlCount: 27 },
    {
      ...trip,
      departureAt: new Date("2026-09-01T08:00:00Z"),
      arrivalAt: new Date("2026-09-01T10:00:00Z"),
      controlCount: 28,
    },
  );
  const files = unzipSync(await mileageReport(rows));
  const sheets = Object.keys(files).filter((key) =>
    /^xl\/worksheets\/sheet\d+\.xml$/.test(key),
  );
  assert.equal(sheets.length, 5);
  const workbook = strFromU8(files["xl/workbook.xml"]);
  assert.match(workbook, /2026-08 Chofer/);
  assert.match(workbook, /2026-09 Chofer/);
  assert.match(strFromU8(files[sheets[0]]), /<c r="J28"[^>]*><v>23<\/v>/);
  for (const [index, expected] of [24, 26, 27, 28].entries()) {
    assert.match(
      strFromU8(files[sheets[index + 1]]),
      new RegExp('<c r="J5"[^>]*><v>' + expected + "</v>"),
    );
  }
});

test("filtros sin viajes devuelven un formulario vacío y los rangos excesivos se pueden acotar", async () => {
  const files = unzipSync(await mileageReport([]));
  assert.match(strFromU8(files["xl/workbook.xml"]), /Planilla de km/);
  assert.doesNotMatch(
    strFromU8(files["xl/sharedStrings.xml"]),
    /QA001ZZ|Chofer \/ de prueba/,
  );
  const oversized = Array.from({ length: 251 }, (_, i) => ({
    ...trip,
    driverId: String(i),
  }));
  assert.throws(() => mileageReport(oversized), /Acotá el período/);
});

test("el mes completo cabe en una hoja con patente por viaje y totales mensuales", async () => {
  const trips = Array.from({ length: 30 }, (_, index) => ({
    ...trip,
    truck: { plate: index % 2 ? "QA002ZZ" : "QA001ZZ" },
    destination: "Localidad de destino con un recorrido largo",
    endKm: trip.startKm + index + 1,
    controlCount: index === 1 ? null : index,
  }));
  const files = unzipSync(await monthlyMileageReport(trips));
  assert.deepEqual(
    Object.keys(files).filter((name) =>
      /^xl\/worksheets\/sheet\d+\.xml$/.test(name),
    ),
    ["xl/worksheets/sheet1.xml"],
  );
  const workbook = strFromU8(files["xl/workbook.xml"]);
  const sheet = strFromU8(files["xl/worksheets/sheet1.xml"]);
  const strings = strFromU8(files["xl/sharedStrings.xml"]);
  assert.match(workbook, /_xlnm.Print_Titles[^>]*>'Viajes del mes'!\$1:\$4/);
  assert.match(sheet, /fitToWidth="1" fitToHeight="0"/);
  assert.match(strings, /CONVENCIÓN COLECTIVA/);
  assert.match(strings, /FIRMA DEL TRABAJADOR/);
  assert.match(strings, /Patente/);
  assert.doesNotMatch(strings, /N° DE PATENTE/);
  const sharedStrings = sharedStringValues(strings);
  for (const [index, item] of trips.entries()) {
    const row = index + 5;
    assert.match(sheet, new RegExp(`<c r="G${row}"[^>]*><v>${index + 1}</v>`));
    assert.match(
      sheet,
      new RegExp(
        `<c r="M${row}"[^>]* t="s"><v>${sharedStrings.indexOf(item.truck.plate)}</v>`,
      ),
    );
  }
  assert.match(sheet, /<c r="J5"[^>]*><v>0<\/v>/);
  assert.match(sheet, /<c r="J6"[^>]*\/>/);
  assert.match(sheet, /<c r="G35"[^>]*><f>[^<]*SUM\(G5:G34\)/);
  assert.match(sheet, /COUNT\(J5:J34\)=COUNT\(A5:A34\)/);
});
