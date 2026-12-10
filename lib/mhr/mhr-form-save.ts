/**
 * The capacity, financing, rent and power figures of the machine-hour calculator the MHR form once had. The form no longer shows
 * them: a machine's rate is its Direct + Indirect overhead, entered directly.
 *
 * A new record still has to carry them (the columns are required), so it is given fixed placeholders that the rate never reads.
 * A stored record sends none of them: the update leaves every field it is not sent as it is, so the machine keeps its own shifts,
 * working days, utilisation, installation and payback. Sending the placeholders on every save used to overwrite them.
 */
export interface CalculatorFields {
  shiftsPerDay: number;
  hoursPerShift: number;
  workingDaysPerYear: number;
  plannedMaintenanceHoursPerYear: number;
  capacityUtilizationRate: number;
  landedMachineCost: number;
  accessoriesCostPercentage: number;
  installationCostPercentage: number;
  paybackPeriodYears: number;
  interestRatePercentage: number;
  insuranceRatePercentage: number;
  maintenanceCostPercentage: number;
  machineFootprintSqm: number;
  rentPerSqmPerMonth: number;
  powerKwhPerHour: number;
  electricityCostPerKwh: number;
  adminOverheadPercentage: number;
  profitMarginPercentage: number;
}

/** What a save sends for the calculator's figures: placeholders for a new record, nothing for a stored one. */
export function calculatorFieldsForSave(isNew: boolean, machineHourRateLocal: number): CalculatorFields | Record<string, never> {
  if (!isNew) return {};
  return {
    shiftsPerDay: 1, hoursPerShift: 8, workingDaysPerYear: 250, plannedMaintenanceHoursPerYear: 0, capacityUtilizationRate: 85,
    // Required to be above zero; the rate does not read it.
    landedMachineCost: machineHourRateLocal > 0 ? machineHourRateLocal : 1,
    accessoriesCostPercentage: 0, installationCostPercentage: 10, paybackPeriodYears: 10, interestRatePercentage: 0,
    insuranceRatePercentage: 0, maintenanceCostPercentage: 0, machineFootprintSqm: 0, rentPerSqmPerMonth: 0, powerKwhPerHour: 0,
    electricityCostPerKwh: 0, adminOverheadPercentage: 0, profitMarginPercentage: 0,
  };
}
