// Loaded only by the CLI tests, in their own Node process.
globalThis.fetch = async (url, options) => {
  if (options.method === 'POST') {
    console.error('Mock POST received');
    return Response.json({ success: true, results: { submitted: JSON.parse(options.body) } });
  }
  const data = [
    { patient_id: 'A', blood_pressure: '125/80', temperature: 101, age: 25 },
    { patient_id: 'B', blood_pressure: '150/', temperature: 98, age: 65 },
  ];
  return Response.json({ data, pagination: { page: 1, total: data.length } });
};
