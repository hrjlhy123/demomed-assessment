import assert from 'node:assert/strict';
import test from 'node:test';
import { buildAlerts, scorePatient } from '../src/scoring.js';

const normal = { blood_pressure: '119/79', temperature: 99.5, age: 39 };

test('blood pressure uses the higher stage across both readings', () => {
  for (const [reading, expected] of [
    ['119/79', 0], ['120/79', 1], ['129/79', 1],
    ['130/79', 2], ['139/79', 2], ['119/80', 2], ['125/89', 2],
    ['140/79', 3], ['119/90', 3], ['135/90', 3], ['145/85', 3],
  ]) {
    const result = scorePatient({ ...normal, blood_pressure: reading });
    assert.equal(result.bloodPressure, expected, reading);
    assert.deepEqual(result.invalidFields, []);
  }
});

test('temperature and age include the correct endpoints', () => {
  for (const [temperature, expected] of [[99.5, 0], [99.6, 1], [100.9, 1], [101, 2]]) {
    assert.equal(scorePatient({ ...normal, temperature }).temperature, expected);
  }
  for (const [age, expected] of [[39, 0], [40, 1], [65, 1], [66, 2]]) {
    assert.equal(scorePatient({ ...normal, age }).age, expected);
  }
});

test('decimal strings allow surrounding whitespace', () => {
  assert.deepEqual(scorePatient({ blood_pressure: ' 139.5 / 90 ', temperature: ' 101.0 ', age: ' 66 ' }), {
    bloodPressure: 3, temperature: 2, age: 2, total: 7, invalidFields: [],
  });
});

test('missing fields each score zero and are all reported', () => {
  assert.deepEqual(scorePatient({}), {
    bloodPressure: 0, temperature: 0, age: 0, total: 0,
    invalidFields: ['blood_pressure', 'temperature', 'age'],
  });
});

test('malformed values cannot contribute points or discard valid fields', () => {
  const invalid = [null, undefined, '', '  ', false, true, NaN, Infinity, [], {}, '0xFF', '1e2'];
  const cases = {
    blood_pressure: [...invalid, '150/', '/90', 'INVALID', 'N/A', '150', 150, '150/90/80', '150/90x', 'x/90'],
    temperature: [...invalid, 'TEMP_ERROR', 'invalid', '101F'],
    age: [...invalid, 'fifty-three', 'unknown', '70 years'],
  };
  const patient = { patient_id: 'P', blood_pressure: '150/90', temperature: 101, age: 70 };
  const expectedTotals = { blood_pressure: 4, temperature: 5, age: 5 };
  for (const [field, values] of Object.entries(cases)) {
    for (const value of values) {
      const row = { ...patient, [field]: value };
      const result = scorePatient(row);
      assert.deepEqual(result.invalidFields, [field], String(value));
      assert.equal(result.total, expectedTotals[field]);
      assert.deepEqual(buildAlerts([row]).data_quality_issues, ['P']);
    }
  }
});

test('scores below and at four keep valid contributions when other fields fail', () => {
  const rows = [
    { patient_id: 'mixed', blood_pressure: '125/80', temperature: 101, age: 25 },
    { patient_id: 'partial', blood_pressure: '150/', temperature: 99.6, age: 65 },
    { patient_id: 'bad-temp', blood_pressure: '140/79', temperature: 'TEMP_ERROR', age: 40 },
    { patient_id: 'below', blood_pressure: '129/79', temperature: 99.5, age: 66 },
  ];
  assert.deepEqual(rows.map(row => scorePatient(row).total), [4, 2, 4, 3]);
  assert.deepEqual(buildAlerts(rows), {
    high_risk_patients: ['bad-temp', 'mixed'],
    fever_patients: ['mixed', 'partial'],
    data_quality_issues: ['bad-temp', 'partial'],
  });
});

test('alerts overlap, include exact thresholds, and sort distinct IDs', () => {
  const rows = [
    { ...normal, patient_id: 'P3', blood_pressure: '140/79', temperature: 99.6, age: null },
    { ...normal, patient_id: 'P2', blood_pressure: '140/79' },
    { ...normal, patient_id: 'P1', blood_pressure: 'INVALID', temperature: 101, age: 66 },
    { ...normal, patient_id: 'P4', temperature: 99.6 },
    { ...normal, patient_id: 'P5', age: 'unknown' },
  ];
  assert.deepEqual(buildAlerts([...rows, ...rows]), {
    high_risk_patients: ['P1', 'P3'],
    fever_patients: ['P1', 'P3', 'P4'],
    data_quality_issues: ['P1', 'P3', 'P5'],
  });
});
