import writeXlsxFile, {
  type CellObject,
  type Row,
  type Sheet,
  type SheetData,
} from "write-excel-file/node";
import { BUSINESS_TIMEZONE } from "./config.js";
import { ensure } from "./errors.js";
import { parseKm100Context } from "./holiday-domain.js";
import { tripDistance, type TripMileage } from "./trip-mileage.js";

export interface MileageTrip extends TripMileage {
  driverId: string;
  truckId: string;
  driver: { cuil?: string | null; user: { name: string } };
  truck: { plate: string };
  departureAt: Date;
  arrivalAt: Date;
  origin: string;
  destination: string;
  controlCount: number | null;
  km100?: number | null;
  km100Context?: string | null;
}

const localDate = new Intl.DateTimeFormat("en-CA", {
  timeZone: BUSINESS_TIMEZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});
const localTime = new Intl.DateTimeFormat("en-GB", {
  timeZone: BUSINESS_TIMEZONE,
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});
const monthLabel = new Intl.DateTimeFormat("es-AR", {
  timeZone: BUSINESS_TIMEZONE,
  year: "numeric",
  month: "long",
});
const slotsPerPage = 24;
const maxFormPages = 250;
type FormLine = {
  trip: MileageTrip;
  slots: number;
  commonKm?: number;
  km100?: number;
  note?: string;
};
const headers = [
  "FECHA",
  "HORA",
  "Sale de",
  "FECHA",
  "HORA",
  "Llega a",
  "Km\ncomunes\n4.2.3",
  "Km\nal 100 %\n4.2.3",
  "Viático\nx km\n4.2.4",
  "Control de\nDescarga\n4.2.6",
  "Simple\nPresencia\n4.2.5 B",
  "Permanencia\nfuera\nResidencia",
];
const columns = [11, 7, 18, 11, 7, 18, 10.5, 10.5, 10.5, 13, 11, 14].map(
  (width) => ({ width }),
);
const monthlySheetName = "Viajes del mes";

function printOptions(
  monthly: boolean,
): NonNullable<Parameters<typeof writeXlsxFile>[1]> {
  return {
    fontFamily: "Calibri",
    fontSize: 10,
    features: [
      {
        files: {
          transform: {
            "xl/workbook.xml": {
              transform(xml) {
                if (!monthly) return xml;
                return xml.replace(
                  "<definedNames/>",
                  `<definedNames><definedName name="_xlnm.Print_Titles" localSheetId="0">'${monthlySheetName}'!$1:$4</definedName></definedNames>`,
                );
              },
            },
            "xl/worksheets/sheet{id}.xml": {
              transformElementAttributes(tag, attrs) {
                if (tag === "pageSetup")
                  return {
                    ...attrs,
                    paperSize: 1,
                    fitToWidth: 1,
                    fitToHeight: monthly ? 0 : 1,
                  };
                return attrs;
              },
              transform(xml) {
                return xml.replace(
                  "<sheetViews>",
                  '<sheetPr><pageSetUpPr fitToPage="1"/></sheetPr><sheetViews>',
                );
              },
            },
          },
        },
      },
    ],
  };
}

function dateAndTime(instant: Date): CellObject[] {
  const date = new Date(localDate.format(instant) + "T00:00:00Z");
  const [hours, minutes] = localTime.format(instant).split(":").map(Number);
  return [
    { value: date, type: Date, format: "dd/mm/yy" },
    { value: (hours * 60 + minutes) / 1440, type: Number, format: "hh:mm" },
  ];
}

const compact = (value: string) => value.trim().replace(/\s+/gu, " ");

// Reserve room for wrapped text, including long locality or customer names.
function wrappedLines(value: string, width: number) {
  let lines = 1;
  let used = 0;
  for (const word of compact(value).split(" ")) {
    if (used && used + 1 + word.length > width) {
      lines++;
      used = 0;
    }
    used += (used ? 1 : 0) + word.length;
    while (used > width) {
      lines++;
      used -= width;
    }
  }
  return lines;
}

function grid(cells: CellObject[], height: number): Row {
  return cells.map((cell, i) => ({
    ...cell,
    height,
    align: cell.align ?? "center",
    alignVertical: "center",
    borderColor: "#000000",
    borderStyle: "thin",
    ...(i === 0 ? { leftBorderStyle: "medium" as const } : {}),
    ...(i === cells.length - 1 ? { rightBorderStyle: "medium" as const } : {}),
  }));
}

function formLine(trip: MileageTrip): FormLine {
  const distance = tripDistance(trip);
  const context = parseKm100Context(trip.km100Context);
  const km100 =
    context?.mode === "PENDING" ? undefined : (trip.km100 ?? undefined);
  const slots = Math.max(
    wrappedLines(trip.origin, 16),
    wrappedLines(trip.destination, 16),
  );
  if (km100 === undefined) {
    const note = `${distance} km recorridos · reparto pendiente`;
    return { trip, note, slots: Math.max(slots, wrappedLines(note, 22)) };
  }
  return { trip, slots, commonKm: distance - km100, km100 };
}

function tripLine(
  { trip, slots, commonKm, km100, note }: FormLine,
  monthly: boolean,
  showNotes: boolean,
) {
  return grid(
    [
      ...dateAndTime(trip.departureAt),
      { value: compact(trip.origin), type: String, wrap: true },
      ...dateAndTime(trip.arrivalAt),
      { value: compact(trip.destination), type: String, wrap: true },
      { value: commonKm, type: Number },
      { value: km100, type: Number },
      {},
      { value: trip.controlCount ?? undefined, type: Number },
      {},
      {},
      ...(monthly ? [{ value: trip.truck.plate, type: String }] : []),
      ...(showNotes ? [{ value: note, type: String, wrap: true }] : []),
    ],
    15 * slots,
  );
}

function mergedRow(...cells: CellObject[]): Row {
  return cells.flatMap((cell) => [
    cell,
    ...Array((cell.columnSpan ?? 1) - 1).fill(null),
  ]);
}
function formSheet(
  lines: FormLine[],
  sheetNumber: number | "monthly",
): Sheet<Buffer> {
  const monthly = sheetNumber === "monthly";
  const showNotes = lines.some((line) => line.note !== undefined);
  const sheetHeaders = [...headers];
  const sheetColumns = [...columns];
  if (monthly) {
    sheetHeaders.push("Patente");
    sheetColumns.push({ width: 13 });
  }
  if (showNotes) {
    sheetHeaders.push("Observación de km");
    sheetColumns.push({ width: 24 });
  }
  const columnCount = sheetHeaders.length;
  const first = lines[0]?.trip;
  const month = first ? localDate.format(first.departureAt).slice(0, 7) : "";
  const driver = first ? compact(first.driver.user.name) : "";
  const cuil =
    first?.driver.cuil?.replace(/^(\d{2})(\d{8})(\d)$/, "$1-$2-$3") ?? "";
  const plate = first?.truck.plate ?? "";
  const heading = (
    value: string,
    columnSpan: number,
    height = 23,
  ): CellObject => ({
    value,
    type: String,
    columnSpan,
    height,
    alignVertical: "center",
    wrap: true,
  });
  const signatureLine = {
    columnSpan: 3,
    bottomBorderStyle: "thin" as const,
    bottomBorderColor: "#000000",
  };
  const data: SheetData = [
    mergedRow(
      {
        ...heading("CONVENCIÓN COLECTIVA DE TRABAJO 40/89", 6),
        textDecoration: { underline: true },
      },
      heading(
        "NRO DE ÍTEMS 4/2/3, 4/2/4, 4/2/5, 4/2/6, 4/2/17 y 6.1.2.",
        columnCount - 6,
      ),
    ),
    mergedRow(
      heading("EMPLEADOR: TOMASINI NORBERTO DAVID", 6),
      heading("CUIT: 20-22054852-0", 2),
      heading(
        first ? monthLabel.format(first.departureAt) : "",
        columnCount - 10,
      ),
      heading("N°", 1),
      { bottomBorderStyle: "thin", bottomBorderColor: "#000000" },
    ),
    mergedRow(
      heading(
        "NOMBRE DEL CONDUCTOR: " + driver,
        6,
        driver.length > 40 ? 45 : 26,
      ),
      heading("CUIL:", 1),
      ...(monthly
        ? [heading(cuil, columnCount - 7)]
        : [
            heading(cuil, 2),
            heading("N° DE PATENTE: " + plate, columnCount - 9),
          ]),
    ),
    grid(
      sheetHeaders.map((value) => ({
        value,
        type: String,
        wrap: true,
        topBorderStyle: "medium",
      })),
      44,
    ),
  ];
  let usedSlots = 0;
  for (const line of lines) {
    data.push(tripLine(line, monthly, showNotes));
    usedSlots += line.slots;
  }
  if (!monthly) {
    const emptyLine = grid(
      sheetHeaders.map(() => ({})),
      15,
    );
    for (let i = usedSlots; i < slotsPerPage; i++) data.push(emptyLine);
  }
  const last = data.length;
  const totals = headers.map((_, i): CellObject => {
    if (i < 6)
      return i === 5 ? { value: "TOTALES", type: String, align: "left" } : {};
    const letter = "GHIJKL"[i - 6];
    const range = `${letter}5:${letter}${last}`;
    // Show totals for each mileage category and controls only when all trips have a value.
    const complete =
      letter === "G" || letter === "H" || letter === "J"
        ? `AND(COUNT(${range})>0,COUNT(${range})=COUNT(A5:A${last}))`
        : `COUNT(${range})`;
    return { type: "Formula", value: `IF(${complete},SUM(${range}),"")` };
  });
  if (monthly) totals.push({});
  if (showNotes) totals.push({});
  data.push(
    grid(
      totals.map((cell) => ({ ...cell, bottomBorderStyle: "medium" })),
      16,
    ),
  );
  data.push([{ height: 20 }]);
  data.push(
    mergedRow(
      heading("FIRMA DEL EMPLEADOR", 3),
      signatureLine,
      heading("FIRMA DEL TRABAJADOR", 3),
      { ...signatureLine, columnSpan: columnCount - 9 },
    ),
  );
  // Number first for unique, valid Excel tab names even for namesakes and multiple folios.
  const safeDriver = driver.replace(/[\\/:*?\[\]'"\x00-\x1f]/g, " ").trim();
  const prefix = String(sheetNumber) + " " + month + " ";
  const sheet = first
    ? (prefix + safeDriver)
        .slice(0, 31)
        .replace(/[\uD800-\uDBFF]$/u, "")
        .trimEnd()
    : "Planilla de km";
  return {
    sheet: monthly ? monthlySheetName : sheet,
    data,
    columns: sheetColumns,
    showGridLines: false,
    orientation: "landscape",
  };
}

export function monthlyMileageReport(trips: MileageTrip[]) {
  const lines = trips.map(formLine);
  return writeXlsxFile(
    [formSheet(lines, "monthly")],
    printOptions(true),
  ).toBuffer();
}

// The query supplies chronological departure order within each driver's month and truck.
export function mileageReport(trips: MileageTrip[]) {
  const groups = new Map<string, MileageTrip[]>();
  for (const trip of trips) {
    const key = [
      trip.driverId,
      trip.truckId,
      localDate.format(trip.departureAt).slice(0, 7),
    ].join("/");
    const group = groups.get(key);
    if (group) group.push(trip);
    else groups.set(key, [trip]);
  }
  const pages: FormLine[][] = [];
  function startPage() {
    ensure(
      pages.length < maxFormPages,
      400,
      "La descarga supera las 250 planillas. Acotá el período o elegí un chofer o un camión.",
    );
    const page: FormLine[] = [];
    pages.push(page);
    return page;
  }
  for (const group of groups.values()) {
    let page = startPage(),
      slots = 0;
    for (const trip of group) {
      const line = formLine(trip);
      if (page.length && slots + line.slots > slotsPerPage) {
        page = startPage();
        slots = 0;
      }
      page.push(line);
      slots += line.slots;
    }
  }
  if (!pages.length) startPage();
  return writeXlsxFile(
    pages.map((page, i) => formSheet(page, i + 1)),
    printOptions(false),
  ).toBuffer();
}
