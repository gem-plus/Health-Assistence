function App() {
  return (
    <main className="min-h-screen bg-slate-50 px-6 py-20 text-slate-900">
      <section className="mx-auto max-w-2xl rounded-2xl bg-white p-10 shadow-sm ring-1 ring-slate-200">
        <p className="text-sm font-semibold uppercase tracking-widest text-teal-700">
          Academic project
        </p>
        <h1 className="mt-4 text-4xl font-bold tracking-tight">
          Health Screening Assistant
        </h1>
        <p className="mt-4 text-lg leading-8 text-slate-600">
          A multimodal health-screening aid for exploring symptoms and image
          screening results.
        </p>
        <p className="mt-8 rounded-lg bg-amber-50 p-4 text-sm leading-6 text-amber-900">
          This prototype is a screening aid, not a medical diagnosis. Consult
          a qualified healthcare professional for medical advice.
        </p>
      </section>
    </main>
  );
}

export default App;
