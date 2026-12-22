/** What an owner can recognise on board, grouped by the job it does. */
export const EQUIPMENT_GROUPS = [
  { id: "store", label: "Store power" },
  { id: "charge", label: "Charge batteries" },
  { id: "use", label: "Use power" },
  { id: "online", label: "Get online" },
  { id: "navigate", label: "Navigate" },
  { id: "water", label: "Water" },
  { id: "other", label: "Something else" },
] as const;
export type EquipmentGroup = (typeof EQUIPMENT_GROUPS)[number]["id"];

export const EQUIPMENT_KINDS = [
  "house_battery", "starter_battery", "solar_panels", "solar_controller", "shore_charger", "inverter", "distribution_panel",
  "fridge", "water_pump", "water_tank", "chartplotter", "instruments", "ais", "nmea_backbone", "router", "starlink", "cameras", "other",
] as const;
export type EquipmentKind = (typeof EQUIPMENT_KINDS)[number];

export interface EquipmentDef {
  kind: EquipmentKind;
  label: string;
  hint: string;
  group: EquipmentGroup;
  /** true: "5 solar panels" is one entry with a quantity. false: every one is its own device. */
  counted: boolean;
  /** Draws electrical power; James asks how when nothing is known. */
  needsPower: boolean;
  /** Needs or gives internet access. */
  internet?: "provider" | "relay" | "user";
  /** Lower-case names used by search, the importer and "Tell James". */
  aliases: string[];
  /** Usual zone, used only as a tentative suggestion. */
  typicalZone?: string;
  models?: string[];
  /** Metric ids that can be shown beside a single device of this kind. */
  metrics?: string[];
}

export const EQUIPMENT: EquipmentDef[] = [
  { kind: "house_battery", label: "House battery", hint: "Runs lights, fridge and electronics", group: "store", counted: false, needsPower: false, aliases: ["house battery", "house bank", "service battery", "domestic battery", "leisure battery", "house batteries", "battery bank"], models: ["Victron Smart Lithium", "Victron AGM", "Mastervolt MLI Ultra"], metrics: ["energy.battery.house.voltage", "energy.battery.house.stateOfCharge", "energy.battery.house.current"] },
  { kind: "starter_battery", label: "Starter battery", hint: "Starts the engine", group: "store", counted: false, needsPower: false, aliases: ["starter battery", "engine battery", "start battery", "cranking battery"] },
  { kind: "solar_panels", label: "Solar panels", hint: "On the arch, deck or bimini", group: "charge", counted: true, needsPower: false, aliases: ["solar panel", "solar panels", "panels", "pv", "solar"], metrics: ["energy.solar.power"] },
  { kind: "solar_controller", label: "Solar controller", hint: "Sits between the panels and the battery", group: "charge", counted: false, needsPower: false, aliases: ["solar controller", "solar charge controller", "charge controller", "mppt", "smartsolar", "bluesolar", "solar charger"], models: ["Victron SmartSolar 75/15", "Victron SmartSolar 100/30", "Victron SmartSolar 100/50", "Victron BlueSolar 75/15"] },
  { kind: "shore_charger", label: "Shore charger", hint: "Charges when you are plugged in", group: "charge", counted: false, needsPower: false, aliases: ["shore charger", "battery charger", "shore power charger", "mains charger", "charger"], models: ["Victron Blue Smart IP22", "Mastervolt ChargeMaster"], metrics: ["energy.shore.connected"] },
  { kind: "inverter", label: "Inverter", hint: "Makes household (AC) power from the battery", group: "use", counted: false, needsPower: true, aliases: ["inverter", "inverter/charger", "multiplus", "phoenix inverter"], models: ["Victron Phoenix 12/800", "Victron MultiPlus 12/1600", "Victron MultiPlus 12/3000"] },
  { kind: "distribution_panel", label: "Distribution panel", hint: "The board with switches and breakers", group: "use", counted: false, needsPower: true, aliases: ["distribution panel", "switch panel", "breaker panel", "electrical panel", "dc panel", "switchboard", "panel board"], typicalZone: "nav-table" },
  { kind: "fridge", label: "Fridge", hint: "Fridge or cool box", group: "use", counted: false, needsPower: true, aliases: ["fridge", "refrigerator", "cool box", "coolbox", "freezer"], typicalZone: "galley" },
  { kind: "router", label: "Router", hint: "The boat's own Wi-Fi", group: "online", counted: false, needsPower: true, internet: "relay", aliases: ["router", "wifi router", "wi-fi", "wifi", "4g router", "lte router", "5g router"], models: ["Teltonika RUTX50", "Teltonika RUT241", "GL.iNet Spitz"] },
  { kind: "starlink", label: "Starlink", hint: "Satellite internet", group: "online", counted: false, needsPower: true, internet: "provider", aliases: ["starlink", "satellite internet", "starlink dish", "dishy"], models: ["Starlink Mini", "Starlink Standard"] },
  { kind: "cameras", label: "Cameras", hint: "Security or deck cameras", group: "online", counted: true, needsPower: true, internet: "user", aliases: ["camera", "cameras", "security camera", "webcam", "cctv"] },
  { kind: "chartplotter", label: "Chartplotter", hint: "The navigation screen", group: "navigate", counted: false, needsPower: true, aliases: ["chartplotter", "chart plotter", "plotter", "mfd", "axiom", "multifunction display"], models: ["Raymarine Axiom 9", "Raymarine Axiom 12", "Garmin GPSMAP", "B&G Zeus"], metrics: ["navigation.position"] },
  { kind: "instruments", label: "Instruments", hint: "Wind, depth and speed displays", group: "navigate", counted: true, needsPower: true, aliases: ["instrument", "instruments", "wind instrument", "depth sounder", "speed log", "displays"], typicalZone: "cockpit", metrics: ["environment.wind.speedApparent", "environment.depth.belowTransducer"] },
  { kind: "ais", label: "AIS", hint: "Sees and is seen by other ships", group: "navigate", counted: false, needsPower: true, aliases: ["ais", "ais transponder", "ais receiver", "transponder"] },
  { kind: "nmea_backbone", label: "NMEA 2000 network", hint: "The cable that links navigation equipment", group: "navigate", counted: false, needsPower: false, aliases: ["nmea backbone", "nmea 2000", "nmea2000", "n2k", "backbone", "seatalkng", "nmea network"] },
  { kind: "water_tank", label: "Water tank", hint: "Fresh water", group: "water", counted: false, needsPower: false, aliases: ["water tank", "fresh water tank", "tank", "freshwater tank"], metrics: ["water.fresh.level"] },
  { kind: "water_pump", label: "Fresh water pump", hint: "Pushes water to the taps", group: "water", counted: false, needsPower: true, aliases: ["fresh water pump", "water pump", "freshwater pump", "pressure pump", "pump"] },
  { kind: "other", label: "Something else", hint: "Name it yourself", group: "other", counted: false, needsPower: false, aliases: [] },
];

export const EQUIPMENT_BY_KIND: Record<EquipmentKind, EquipmentDef> = Object.fromEntries(EQUIPMENT.map((e) => [e.kind, e])) as Record<EquipmentKind, EquipmentDef>;
