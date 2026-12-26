function decimal(value) {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!/^[+-]?\d+(?:\.\d+)?$/.test(trimmed)) return null;
    value = Number(trimmed);
  }
  return Number.isFinite(value) ? value : null;
}

function pressurePoints(value) {
  if (typeof value !== 'string') return null;
  const parts = value.split('/');
  if (parts.length !== 2) return null;
  const [systolic, diastolic] = parts.map(decimal);
  if (systolic === null || diastolic === null) return null;

  // Check the highest stage first when the two readings disagree.
  if (systolic >= 140 || diastolic >= 90) return 3;
  if (systolic >= 130 || diastolic >= 80) return 2;
  if (systolic >= 120) return 1;
  return 0;
}

export function scorePatient(row) {
  const invalidFields = [];
  function valueOrZero(field, value) {
    if (value !== null) return value;
    invalidFields.push(field);
    return 0;
  }

  const bloodPressure = valueOrZero('blood_pressure', pressurePoints(row.blood_pressure));
  const degrees = valueOrZero('temperature', decimal(row.temperature));
  const years = valueOrZero('age', decimal(row.age));
  const temperature = degrees >= 101 ? 2 : degrees >= 99.6 ? 1 : 0;
  const age = years > 65 ? 2 : years >= 40 ? 1 : 0;
  const total = bloodPressure + temperature + age;
  return { bloodPressure, temperature, age, total, invalidFields };
}

export function buildAlerts(rows) {
  const highRisk = new Set();
  const fever = new Set();
  const quality = new Set();

  for (const row of rows) {
    const { total, temperature, invalidFields } = scorePatient(row);
    if (total >= 4) highRisk.add(row.patient_id);
    if (temperature > 0) fever.add(row.patient_id);
    if (invalidFields.length) quality.add(row.patient_id);
  }

  return {
    high_risk_patients: [...highRisk].sort(),
    fever_patients: [...fever].sort(),
    data_quality_issues: [...quality].sort(),
  };
}
