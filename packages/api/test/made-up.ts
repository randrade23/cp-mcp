/** A made-up railway, in the shapes CP answers with. No name, code, number, time or price here is CP's. */
import type {
  CpBasePrice,
  CpJourney,
  CpJourneySearchResponse,
  CpStation,
  CpStationStop,
  CpStationTimetable,
  CpTrain,
  CpTrainStop,
  CpTrainTimetable,
  CpTravelSection,
} from "../src/cp/types.js";

const NAMES = {
  "90-100": "Porto Novo",
  "90-110": "Vale Claro",
  "90-120": "Monte Sereno",
  "90-130": "Águas Mansas - Moinho",
  "90-140": "Ponte Alta",
  "90-150": "Fonte Fria",
  "90-160": "Ribeira Longa",
  "90-170": "Serra Dourada",
  "90-180": "Campo Verde",
  "90-190": "Vila Serena",
  "90-200": "Praia Larga",
  "90-210": "Cidade Nova",
} as const;
type Code = keyof typeof NAMES;
const station = (code: Code) => ({ code, designation: NAMES[code] });

const SERVICES = { AP: "Alfa Pendular", IC: "Intercidades", R: "Regional", U: "Urbano", TC: "Transporte Complementar" };
const service = (code: keyof typeof SERVICES) => ({ code, designation: SERVICES[code] });

/** Coordinates as CP sends them: strings, with float noise. */
const at = (latitude: string, longitude: string) => ({ latitude, longitude });
const POSITIONS: Partial<Record<Code, { latitude: string; longitude: string }>> = {
  "90-100": at("40.10000228881836", "-8.300000190734863"),
  "90-110": at("40.01499938964844", "-8.300000190734863"),
  "90-120": at("40.10499954223633", "-8.199999809265137"),
  "90-130": at("40.00899887084961", "-8.300000190734863"),
  "90-140": at("40.20000076293945", "-8.100000381469727"),
};

/** GET /stations */
export const stations = (): CpStation[] =>
  (Object.keys(NAMES) as Code[]).map((code, i) => ({
    ...station(code),
    ...(POSITIONS[code] ?? at(String(41 + i / 10), "-8.5")),
    railways: code === "90-140" ? ["1", "3", "6"] : ["1"],
  })) as CpStation[];

/** GET /trains: here services have numbers, and rows repeat. */
export const trains = (): CpTrain[] => {
  const row = (trainNumber: number, code: string, designation: string, from: Code, to: Code): CpTrain => ({
    trainNumber,
    trainService: { code, designation },
    trainOrigin: station(from),
    trainDestination: station(to),
  });
  return [
    row(901, "1", "Alfa Pendular", "90-100", "90-210"),
    row(901, "1", "Alfa Pendular", "90-100", "90-210"),
    row(702, "2", "Intercidades", "90-170", "90-210"),
    row(5001, "55", "Urbano", "90-140", "90-200"),
    row(5002, "5", "Urbano", "90-200", "90-140"),
    row(3001, "4", "Regional", "90-140", "90-170"),
  ];
};

/** GET /trains/702/timetable/2026-11-18, about 22:10 that evening: 15 minutes late, and past Praia Larga. */
export function runningTrain(): CpTrainTimetable {
  const rows: [Code, string | null, string | null, number, string | null, string | null][] = [
    ["90-170", null, "18:10", 1, null, "18:11"],
    ["90-160", "18:30", "18:31", 0, "18:30", "18:31"],
    ["90-150", "18:50", "18:51", 2, "18:52", "18:53"],
    ["90-140", "19:10", "19:12", 0, "19:10", "19:12"],
    ["90-130", "19:30", "19:31", 1, "19:31", "19:32"],
    ["90-120", "19:50", "19:51", 1, "19:51", "19:52"],
    ["90-110", "20:15", "20:16", 9, "20:24", "20:25"],
    ["90-100", "20:40", "20:42", 12, "20:52", "20:54"],
    ["90-200", "21:50", "21:51", 17, "22:07", "22:08"],
    ["90-190", "22:20", "22:21", 15, "22:35", "22:36"],
    ["90-180", "22:35", "22:36", 15, "22:50", "22:51"],
    ["90-210", "22:50", null, 15, "23:05", null],
  ];
  const trainStops: CpTrainStop[] = rows.map(([code, arrival, departure, delay, ETA, ETD], i) => ({
    station: station(code),
    arrival,
    departure,
    platform: String((i % 3) + 1),
    ...at("40.5", "-8.25"),
    delay,
    supression: null,
    ETA,
    ETD,
  }));
  return {
    trainNumber: 702,
    serviceCode: service("IC"),
    lastStationCode: "90-200",
    delay: 15,
    occupancy: null,
    latitude: null,
    longitude: null,
    status: "IN_TRANSIT",
    hasDisruptions: false,
    duration: "04h40",
    messages: [],
    trainStops,
  } as CpTrainTimetable;
}

/** GET /stations/90-180/timetable/2026-11-18?view=DEPARTURES&start=20:30 */
export function board(): CpStationTimetable {
  const row = (n: number, code: keyof typeof SERVICES, arrivalTime: string | null, departureTime: string, delay: number, ETA: string, ETD: string): CpStationStop => ({
    trainNumber: n,
    trainService: service(code),
    trainOrigin: station("90-170"),
    trainDestination: station("90-210"),
    arrivalTime,
    departureTime,
    platform: "2",
    delay,
    occupancy: null,
    supression: null,
    ETA,
    ETD,
  });
  return {
    stationStops: [
      row(901, "AP", "20:34", "20:35", 40, "21:14", "21:15"),
      row(704, "IC", "20:50", "20:51", 45, "21:35", "21:36"),
      row(5010, "U", "20:54", "20:56", 5, "20:59", "21:01"),
      row(3010, "R", null, "21:20", 0, "21:15", "21:20"),
      row(702, "IC", "22:35", "22:36", 15, "22:50", "22:51"),
    ],
    messages: [],
  };
}

// ---------- journeys ----------

type Live = Partial<Pick<CpTravelSection, "delay" | "status" | "ETD" | "ETA">>;
/** Station, arrival, departure, then the stop's own live fields. CP sends "00:00" for a time that does not apply. */
type Stop = [Code, string, string, Partial<Pick<CpTrainStop, "delay" | "ETA" | "ETD">>?];

const minutes = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
function duration(from: string, to: string): string {
  const m = (minutes(to) - minutes(from) + 1440) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, "0")}h${String(m % 60).padStart(2, "0")}`;
}

const NOT_LIVE: Live = { delay: null, status: null, ETD: null, ETA: null };
const section = (n: number, code: keyof typeof SERVICES, from: Code, to: Code, dep: string, arr: string, live: Live, stops?: Stop[]) =>
  ({
    trainNumber: n,
    serviceCode: service(code),
    departureStation: station(from),
    arrivalStation: station(to),
    departureTime: dep,
    arrivalTime: arr,
    duration: duration(dep, arr),
    departurePlatform: "1",
    messages: [],
    ...live,
    ...(stops && { trainStops: stops.map(([c, arrival, departure, l]) => ({ station: station(c), arrival, departure, platform: "1", ...l })) }),
  }) as unknown as CpTravelSection;

const price = (travelClass: number, priceType: number, centsValue: number) => ({ travelClass, priceType, centsValue, constraints: [] }) as CpBasePrice;

const journey = (delay: number | null, sections: CpTravelSection[], basePrices = [price(2, 1, 400), price(2, 100, 400)]) => {
  const departureTime = sections[0]!.departureTime;
  const arrivalTime = sections.at(-1)!.arrivalTime;
  return {
    departureTime,
    arrivalTime,
    duration: duration(departureTime, arrivalTime),
    services: [...new Set(sections.map((s) => s.serviceCode.code))].join("|"),
    transferCount: sections.length - 1,
    saleableOnline: false,
    delay,
    basePrices,
    travelSections: sections.map((s, i) => ({ ...s, sequenceNumber: i + 1 })),
  } as unknown as CpJourney;
};

const search = (from: Code, to: Code, travelDate: string, outwardTrip: CpJourney[]) =>
  ({ departureStation: station(from), arrivalStation: station(to), travelDate, outwardTrip }) as CpJourneySearchResponse;

/** POST /journeys for two passengers, there and back. */
export const returnSearch = (): CpJourneySearchResponse => ({
  ...search("90-210", "90-100", "2026-11-20", [
    journey(null, [section(701, "IC", "90-210", "90-100", "07:10", "10:00", NOT_LIVE)], [price(2, 1, 2050), price(1, 1, 3125), price(2, 100, 4100), price(1, 100, 6250)]),
  ]),
  returnDate: "2026-11-22",
  returnTrip: [
    journey(
      null,
      [section(902, "AP", "90-100", "90-210", "08:05", "10:30", NOT_LIVE)],
      [price(2, 1, 3010), price(1, 1, 4500), price(2, 4, 1250), price(1, 4, 2400), price(2, 100, 6020), price(2, 104, 2500), price(1, 100, 9000), price(1, 104, 4800)],
    ),
  ],
});

/**
 * Searches while the trains run, without `trainStops`: CP fills the live section's ETD and ETA with the whole
 * journey's times, and sends no live data on the other leg.
 */
export const whileRunning = {
  /** Vale Claro to Praia Larga, changing at Ponte Alta. */
  changing: () =>
    search("90-110", "90-200", "2026-12-17", [
      journey(1, [
        section(5021, "U", "90-110", "90-140", "10:05", "10:15", { delay: 1, status: "IN_TRANSIT", ETD: "10:06", ETA: "11:31" }),
        section(5001, "U", "90-140", "90-200", "10:20", "11:30", NOT_LIVE),
      ]),
      journey(0, [
        section(5023, "U", "90-110", "90-140", "10:35", "10:45", { delay: 0, status: "IN_TRANSIT", ETD: "10:35", ETA: "12:00" }),
        section(5003, "U", "90-140", "90-200", "10:50", "12:00", NOT_LIVE),
      ]),
      journey(-1, [
        section(5025, "U", "90-110", "90-140", "11:05", "11:15", { delay: -1, status: "CANCELLED", ETD: null, ETA: null }),
        section(706, "IC", "90-140", "90-200", "11:40", "12:25", { delay: -1, status: "AT_ORIGIN", ETD: "11:05", ETA: "12:25" }),
      ]),
    ]),
  /** Fonte Fria to Praia Larga: here the second leg is the live one. */
  secondLegLive: () =>
    search("90-150", "90-200", "2026-12-17", [
      journey(0, [
        section(5041, "U", "90-150", "90-140", "13:10", "13:15", NOT_LIVE),
        section(5007, "U", "90-140", "90-200", "13:25", "14:35", { delay: 0, status: "AT_ORIGIN", ETD: "13:10", ETA: "14:35" }),
      ]),
    ]),
  /** Ponte Alta to Praia Larga, direct. */
  direct: () =>
    search("90-140", "90-200", "2026-12-17", [
      journey(null, [section(5001, "U", "90-140", "90-200", "10:20", "11:30", NOT_LIVE)]),
      journey(-1, [section(706, "IC", "90-140", "90-200", "11:40", "12:25", { delay: -1, status: "AT_ORIGIN", ETD: "11:40", ETA: "12:25" })]),
    ]),
};

const DONE = "COMPLETED";
const CANCELLED: Live = { delay: -1, status: "CANCELLED" };
/** The connection on foot or by metro that CP lists as a train numbered -1. */
const transfer = (dep: string, arr: string) => section(-1, "TC", "90-160", "90-210", dep, arr, {}, [["90-160", "00:00", dep], ["90-210", arr, "00:00"]]);

/** Searches after the trains ran, with `trainStops`: section times are per leg again, and some are missing. */
export const afterRunning = () =>
  search("90-150", "90-210", "2026-12-17", [
    // Direct, 9 minutes late at the end only.
    journey(9, [
      section(5061, "U", "90-150", "90-200", "08:00", "09:10", { delay: 9, status: DONE, ETD: "08:00", ETA: "09:19" }, [
        ["90-150", "00:00", "08:00", { delay: 0, ETA: "07:55", ETD: "08:00" }],
        ["90-200", "09:10", "00:00", { delay: 9, ETA: "09:19" }],
      ]),
    ]),
    // Two legs.
    journey(3, [
      section(5063, "U", "90-150", "90-140", "09:00", "09:05", { delay: 1, status: DONE, ETD: "09:01", ETA: "09:05" }, [
        ["90-150", "00:00", "09:00", { delay: 1, ETA: "08:30", ETD: "09:01" }],
        ["90-140", "09:05", "09:06", { delay: 0, ETA: "09:05", ETD: "09:06" }],
      ]),
      section(5065, "U", "90-140", "90-200", "09:15", "10:25", { delay: 3, status: DONE, ETD: "09:17", ETA: "10:28" }, [
        ["90-140", "09:05", "09:15", { delay: 2, ETA: "09:05", ETD: "09:17" }],
        ["90-200", "10:25", "00:00", { delay: 3, ETA: "10:28" }],
      ]),
    ]),
    // Three legs; the first section has no live fields, though its stops do.
    journey(4, [
      section(5071, "U", "90-150", "90-130", "14:00", "14:12", {}, [
        ["90-150", "00:00", "14:00", { delay: 5, ETA: "13:58", ETD: "14:05" }],
        ["90-130", "14:12", "14:13", { delay: 7, ETA: "14:19", ETD: "14:20" }],
      ]),
      section(5073, "U", "90-130", "90-160", "14:22", "14:50", { delay: 4, status: DONE, ETD: "14:25", ETA: "14:54" }, [
        ["90-130", "14:22", "14:22", { delay: 3, ETA: "14:24", ETD: "14:25" }],
        ["90-160", "14:50", "00:00", { delay: 4, ETA: "14:54" }],
      ]),
      transfer("15:00", "15:30"),
    ]),
    // Three legs; the first is on time by its section, though its stops were late.
    journey(8, [
      section(5075, "U", "90-150", "90-130", "15:00", "15:12", { delay: 0, status: DONE, ETD: "15:03", ETA: "15:14" }, [
        ["90-150", "00:00", "15:00", { delay: 3, ETA: "15:03", ETD: "15:03" }],
        ["90-130", "15:12", "15:13", { delay: 2, ETA: "15:14", ETD: "15:15" }],
      ]),
      section(5077, "U", "90-130", "90-160", "15:22", "15:50", { delay: 8, status: DONE, ETD: "15:29", ETA: "15:58" }, [
        ["90-130", "15:22", "15:22", { delay: 7, ETA: "15:28", ETD: "15:29" }],
        ["90-160", "15:50", "00:00", { delay: 8, ETA: "15:58" }],
      ]),
      transfer("16:00", "16:30"),
    ]),
    // No ETD at the first stop (its own delay is 0), though the section says 12 minutes late.
    journey(12, [
      section(5081, "U", "90-150", "90-180", "17:00", "17:40", { delay: 12, status: DONE, ETA: "17:47" }, [
        ["90-150", "00:00", "17:00", { delay: 0, ETA: "16:58" }],
        ["90-180", "17:40", "17:41", { delay: 7, ETA: "17:47", ETD: "17:48" }],
      ]),
      section(5083, "U", "90-180", "90-210", "17:55", "18:02", {}, [["90-180", "17:54", "17:55"], ["90-210", "18:02", "00:00"]]),
    ]),
    // The second leg is cancelled.
    journey(1, [
      section(5085, "U", "90-150", "90-180", "22:00", "22:40", { delay: 1, status: DONE, ETD: "22:00", ETA: "22:42" }, [
        ["90-150", "00:00", "22:00", { delay: 0, ETA: "21:50", ETD: "22:00" }],
        ["90-180", "22:40", "22:41", { delay: 1, ETA: "22:42", ETD: "22:42" }],
      ]),
      section(5087, "U", "90-180", "90-210", "22:55", "23:02", CANCELLED, [["90-180", "22:54", "22:55"], ["90-210", "23:02", "00:00"]]),
    ]),
    // Direct, cancelled, past midnight.
    journey(null, [section(5089, "U", "90-150", "90-200", "23:15", "00:25", CANCELLED, [["90-150", "00:00", "23:15"], ["90-200", "00:25", "00:00"]])]),
  ]);
