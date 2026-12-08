import { Decimal, d } from './decimal.js';

export interface PaperDimensions {
  code: string;
  name: string;
  widthMm: number;
  heightMm: number;
}

export const STANDARD_PAGE_SIZES: PaperDimensions[] = [
  { code: 'A4', name: 'A4 (210 × 297 مم)', widthMm: 210, heightMm: 297 },
  { code: 'A5', name: 'A5 (148 × 210 مم)', widthMm: 148, heightMm: 210 },
  { code: 'B5', name: 'B5 كتاب مدرسي (176 × 250 مم)', widthMm: 176, heightMm: 250 },
  { code: 'ROYAL', name: 'مقاس 17 × 24 سم', widthMm: 170, heightMm: 240 },
  { code: 'QUARTO', name: 'مقاس 20 × 28 سم', widthMm: 200, heightMm: 280 },
];

export const STANDARD_SHEET_SIZES: PaperDimensions[] = [
  { code: '70x100', name: 'فرخ 70 × 100 سم', widthMm: 700, heightMm: 1000 },
  { code: '60x90', name: 'فرخ 60 × 90 سم', widthMm: 600, heightMm: 900 },
  { code: '66x96', name: 'فرخ 66 × 96 سم', widthMm: 660, heightMm: 960 },
  { code: '57x82', name: 'فرخ 57 × 82 سم', widthMm: 570, heightMm: 820 },
  { code: 'SRA3', name: 'ديجيتال SRA3 (320 × 450 مم)', widthMm: 320, heightMm: 450 },
];

export interface PaperCostInput {
  pageCount: number;
  copyCount: number;
  extraCopies?: number;
  pageWidthMm: number;
  pageHeightMm: number;
  sheetWidthMm: number;
  sheetHeightMm: number;
  paperGsm: number;
  printSides: 1 | 2;
  wastePct: number; // e.g., 5 means 5%
  paperPricePerTon?: number;
  paperPricePerSheet?: number;
  // Additional BOM / conversion costs
  inkCostTotal?: number;
  platesCount?: number;
  plateUnitCost?: number;
  coverUnitCost?: number;
  bindingUnitCost?: number;
  laborCost?: number;
  electricityCost?: number;
  machineHours?: number;
  machineHourlyRate?: number;
  maintenanceCost?: number;
  overheadCost?: number;
  manualPaperSheetsOverride?: number;
}

export interface PaperCostResult {
  effectiveCopies: number;
  pagesPerSheetSide: number;
  pagesPerFullSheet: number;
  signaturesPerCopy: string;
  netSheetsRequired: string;
  wasteSheets: string;
  totalSheetsRequired: string;
  reamsRequired: string;
  singleSheetAreaSqm: string;
  singleSheetWeightKg: string;
  totalWeightKg: string;
  totalWeightTons: string;
  estimatedPaperCost: string;
  platesCost: string;
  inkCost: string;
  coversCost: string;
  bindingCost: string;
  directLaborCost: string;
  electricityCost: string;
  machineCost: string;
  maintenanceCost: string;
  overheadCost: string;
  totalEstimatedCost: string;
  estimatedCostPerCopy: string;
}

export function calculateMaxPagesOnSheetSide(
  pageW: number,
  pageH: number,
  sheetW: number,
  sheetH: number
): number {
  if (pageW <= 0 || pageH <= 0 || sheetW <= 0 || sheetH <= 0) return 1;
  // Check both grain orientations (normal and rotated 90 deg)
  const normalFit = Math.floor(sheetW / pageW) * Math.floor(sheetH / pageH);
  const rotatedFit = Math.floor(sheetW / pageH) * Math.floor(sheetH / pageW);
  return Math.max(1, normalFit, rotatedFit);
}

export function calculatePaperAndPrintCost(input: PaperCostInput): PaperCostResult {
  const copies = d(input.copyCount).plus(d(input.extraCopies ?? 0));
  const pageCount = d(input.pageCount);
  const pagesPerSide = calculateMaxPagesOnSheetSide(
    input.pageWidthMm,
    input.pageHeightMm,
    input.sheetWidthMm,
    input.sheetHeightMm
  );
  const sides = input.printSides === 1 ? 1 : 2;
  const pagesPerFullSheet = pagesPerSide * sides;
  const signaturesPerCopy = pageCount.div(pagesPerFullSheet);

  const netSheets = copies.mul(signaturesPerCopy).toDecimalPlaces(0, Decimal.ROUND_CEIL);
  const wasteFactor = d(input.wastePct).div(100);
  const computedWasteSheets = netSheets.mul(wasteFactor).toDecimalPlaces(0, Decimal.ROUND_CEIL);
  const computedTotalSheets = netSheets.plus(computedWasteSheets);

  const totalSheets =
    input.manualPaperSheetsOverride !== undefined && input.manualPaperSheetsOverride > 0
      ? d(input.manualPaperSheetsOverride)
      : computedTotalSheets;
  const wasteSheets = totalSheets.minus(netSheets).lt(0) ? d(0) : totalSheets.minus(netSheets);
  const reamsRequired = totalSheets.div(500);

  // Sheet area in square meters: (W_mm / 1000) * (H_mm / 1000)
  const sheetAreaSqm = d(input.sheetWidthMm).div(1000).mul(d(input.sheetHeightMm).div(1000));
  // Weight of 1 sheet in kg = area(m^2) * gsm / 1000
  const singleSheetWeightKg = sheetAreaSqm.mul(d(input.paperGsm)).div(1000);
  const totalWeightKg = totalSheets.mul(singleSheetWeightKg);
  const totalWeightTons = totalWeightKg.div(1000);

  let paperCost = new Decimal(0);
  if (input.paperPricePerSheet && input.paperPricePerSheet > 0) {
    paperCost = totalSheets.mul(d(input.paperPricePerSheet));
  } else if (input.paperPricePerTon && input.paperPricePerTon > 0) {
    paperCost = totalWeightTons.mul(d(input.paperPricePerTon));
  }

  const platesCost = d(input.platesCount ?? 0).mul(d(input.plateUnitCost ?? 0));
  const inkCost = d(input.inkCostTotal ?? 0);
  const coversCost = copies.mul(d(input.coverUnitCost ?? 0));
  const bindingCost = copies.mul(d(input.bindingUnitCost ?? 0));
  const directLaborCost = d(input.laborCost ?? 0);
  const electricityCost = d(input.electricityCost ?? 0);
  const machineCost = d(input.machineHours ?? 0).mul(d(input.machineHourlyRate ?? 0));
  const maintenanceCost = d(input.maintenanceCost ?? 0);
  const overheadCost = d(input.overheadCost ?? 0);

  const totalEstimatedCost = paperCost
    .plus(platesCost)
    .plus(inkCost)
    .plus(coversCost)
    .plus(bindingCost)
    .plus(directLaborCost)
    .plus(electricityCost)
    .plus(machineCost)
    .plus(maintenanceCost)
    .plus(overheadCost);

  const costPerCopy = copies.gt(0) ? totalEstimatedCost.div(copies) : new Decimal(0);

  return {
    effectiveCopies: copies.toNumber(),
    pagesPerSheetSide: pagesPerSide,
    pagesPerFullSheet,
    signaturesPerCopy: signaturesPerCopy.toFixed(4),
    netSheetsRequired: netSheets.toFixed(0),
    wasteSheets: wasteSheets.toFixed(0),
    totalSheetsRequired: totalSheets.toFixed(0),
    reamsRequired: reamsRequired.toFixed(2),
    singleSheetAreaSqm: sheetAreaSqm.toFixed(4),
    singleSheetWeightKg: singleSheetWeightKg.toFixed(6),
    totalWeightKg: totalWeightKg.toFixed(3),
    totalWeightTons: totalWeightTons.toFixed(4),
    estimatedPaperCost: paperCost.toFixed(2),
    platesCost: platesCost.toFixed(2),
    inkCost: inkCost.toFixed(2),
    coversCost: coversCost.toFixed(2),
    bindingCost: bindingCost.toFixed(2),
    directLaborCost: directLaborCost.toFixed(2),
    electricityCost: electricityCost.toFixed(2),
    machineCost: machineCost.toFixed(2),
    maintenanceCost: maintenanceCost.toFixed(2),
    overheadCost: overheadCost.toFixed(2),
    totalEstimatedCost: totalEstimatedCost.toFixed(2),
    estimatedCostPerCopy: costPerCopy.toFixed(4),
  };
}
