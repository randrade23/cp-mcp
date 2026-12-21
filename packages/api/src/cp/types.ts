/**
 * Raw response shapes of the (private) CP API gateway, as observed from the
 * cp.pt web app. Only fields we use are typed; everything is nullable-ish
 * because CP fills realtime fields only while a train is running.
 */

export interface CpCodeName {
  code: string;
  designation: string;
}

// ---------- travel-api ----------

export interface CpStation {
  code: string; // e.g. "94-31039"
  designation: string;
  latitude: string | null;
  longitude: string | null;
  region: string | null;
  railways: string[] | null;
}

/** One row of GET /trains: the train catalogue lists only origin and destination, never intermediate stops. CP repeats rows. */
export interface CpTrain {
  trainNumber: number;
  trainService: { code: string; designation: string };
  trainOrigin: { code: string; designation: string };
  trainDestination: { code: string; designation: string };
}

/** A stop being skipped / replaced (e.g. by a bus). Shape partially known. */
export interface CpSuppression {
  code?: string;
  designation?: string;
  [k: string]: unknown;
}

export interface CpTrainStop {
  station: CpCodeName;
  arrival: string | null; // "HH:mm"
  departure: string | null;
  platform: string | null;
  latitude: string | null;
  longitude: string | null;
  delay: number | null; // minutes
  supression: CpSuppression | null; // sic
  ETA: string | null;
  ETD: string | null;
}

export interface CpMessage {
  type?: string; // "WARNING", ...
  text?: string; // HTML
}

/** GET /trains/{n}/timetable/{date} */
export interface CpTrainTimetable {
  trainNumber: number;
  serviceCode: CpCodeName; // { code: "IC", designation: "Intercidades" }
  lastStationCode: string | null;
  delay: number | null;
  occupancy: number | null;
  latitude: string | null;
  longitude: string | null;
  status: string | null; // NOT_STARTED | IN_TRANSIT | COMPLETED | CANCELLED
  hasDisruptions: boolean | null;
  duration: string | null; // "04h25"
  messages: CpMessage[] | null;
  trainStops: CpTrainStop[];
}

export interface CpStationStop {
  trainNumber: number;
  trainService: CpCodeName;
  trainOrigin: CpCodeName;
  trainDestination: CpCodeName;
  arrivalTime: string | null;
  departureTime: string | null;
  platform: string | null;
  delay: number | null;
  occupancy: number | null;
  supression: CpSuppression | null;
  ETA: string | null;
  ETD: string | null;
}

/** GET /stations/{code}/timetable/{date}?view=DEPARTURES|ARRIVALS */
export interface CpStationTimetable {
  stationStops: CpStationStop[];
  messages: CpMessage[] | null;
}

export interface CpBasePrice {
  travelClass: number;
  /** 1 = regular/pax, 100 = regular total, 4 = promo/pax, 104 = promo total, 3 = other tariff */
  priceType: number;
  centsValue: number;
  constraints: unknown[];
}

export interface CpTravelSection {
  sequenceNumber: number;
  trainNumber: number;
  serviceCode: CpCodeName;
  departureStation: CpCodeName;
  arrivalStation: CpCodeName;
  departureTime: string;
  arrivalTime: string;
  duration: string | null;
  departurePlatform: string | null;
  arrivalPlatform: string | null;
  delay: number | null;
  occupancy: number | null;
  status: string | null;
  messages: CpMessage[] | null;
  ETA: string | null;
  ETD: string | null;
  trainStops?: CpTrainStop[];
}

export interface CpJourney {
  departureTime: string;
  arrivalTime: string;
  duration: string;
  services: string; // "IC" or "R|IR"
  transferCount: number;
  saleableOnline: boolean;
  delay: number | null;
  bike: number | null;
  mobility: number | null;
  occupancy: number | null;
  basePrices: CpBasePrice[] | null;
  travelSections: CpTravelSection[];
}

/** POST /journeys */
export interface CpJourneySearchResponse {
  departureStation: CpCodeName;
  arrivalStation: CpCodeName;
  travelDate: string;
  returnDate: string | null;
  outwardTrip: CpJourney[] | null;
  returnTrip: CpJourney[] | null;
  messages: CpMessage[] | null;
}

export interface CpJourneySearchRequest {
  departureStationCode: string;
  arrivalStationCode: string;
  travelDate: string;
  returnDate: string | null;
  classes: number[];
  configID: number;
  lang: "PT" | "EN";
  quantities: { quantity: number; type: number }[];
  searchType: number;
  services: string[];
  timeLimit: { startTime: string; endTime: string; limitType: number };
  returnTimeLimit: { startTime: string; endTime: string; limitType: number };
  saleableOnly: boolean;
  username: string;
}
