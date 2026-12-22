// one-off: give the cached models region groups (filter pills) and a 12–15 label Basic set
import fs from "node:fs";
const M = {
  "0c44e2a49d676985": { regions: {
    "Cortex & Lobes": ["Frontal lobe cortex","Parietal lobe cortex","Temporal lobe cortex","Occipital lobe cortex","Limbic cortex","Insula"],
    "Deep Structures": ["Corpus callosum","Fornix & Septum","Basal ganglia","Thalamus","Hypothalamus & Pituitary","Internal capsule","Optic pathway","Ventricular system"],
    "Brainstem & Cerebellum": ["Midbrain","Pons","Medulla oblongata","Cerebellum"],
    "Vessels": ["Internal carotid & Middle cerebral arteries","Anterior cerebral circulation","Vertebrobasilar & Posterior cerebral arterial system"] } },
  "b7613b978a8e3bbb": { regions: {
    "Chambers": ["Right Atrium","Left Atrium","Right Ventricle","Left Ventricle","Papillary Muscles"],
    "Valves": ["Tricuspid Valve","Mitral Valve","Aortic Valve","Pulmonary Valve"],
    "Coronary Arteries": ["Right Coronary Artery","Anterior Interventricular Branch (LAD)","Circumflex Branch of Left Coronary Artery","Posterior Interventricular Branch (PDA)"],
    "Cardiac Veins": ["Great Cardiac Vein","Middle Cardiac Vein","Small Cardiac Vein","Coronary Sinus"],
    "Great Vessels": ["Ascending Aorta","Pulmonary Trunk","Superior Vena Cava","Inferior Vena Cava"] } },
  "d7916b2fd054736a": { regions: {
    "Bones": ["Femur","Tibia","Patella","Fibula"],
    "Muscles": ["Rectus femoris","Vastus lateralis","Vastus medialis","Vastus intermedius","Sartorius","Gracilis","Biceps femoris","Semitendinosus","Semimembranosus","Gastrocnemius","Popliteus"],
    "Ligaments & Menisci": ["Anterior cruciate ligament","Posterior cruciate ligament","Medial meniscus","Lateral meniscus","Medial collateral ligament","Lateral collateral ligament","Patellar ligament"],
    "Vessels": ["Popliteal artery","Popliteal vein"] },
    basic: ["Femur","Tibia","Patella","Fibula","Rectus femoris","Vastus medialis","Biceps femoris","Gastrocnemius","Anterior cruciate ligament","Posterior cruciate ligament","Medial meniscus","Lateral meniscus","Medial collateral ligament","Lateral collateral ligament","Popliteal artery"] },
  "386ec97410f45315": { regions: {
    "Airways": ["Trachea","Main bronchi","Upper lobe bronchial tree","Middle lobe bronchial tree","Lower lobe bronchial tree"],
    "Pulmonary Vessels": ["Pulmonary trunk","Pulmonary arteries","Upper lobar artery","Middle lobar artery","Lower lobar artery","Superior pulmonary veins","Inferior pulmonary veins"],
    "Systemic Vessels": ["Bronchial arteries","Thoracic aorta","Azygos vein"],
    "Diaphragm": ["Diaphragm"] } },
  "f464e6d6ae2a6043": { regions: {
    "Shoulder": ["Clavicle","Scapula","Deltoid","Pectoralis major","Rotator cuff muscles"],
    "Arm": ["Humerus","Biceps brachii","Brachialis","Coracobrachialis","Triceps brachii"],
    "Forearm & Hand": ["Radius","Ulna","Carpal bones","Superficial forearm flexors","Flexor digitorum superficialis","Deep forearm flexors","Superficial forearm extensors","Deep forearm extensors","Intrinsic hand muscles"],
    "Vessels": ["Axillary artery","Brachial artery","Radial artery","Ulnar artery","Superficial venous system"] },
    basic: ["Clavicle","Scapula","Humerus","Radius","Ulna","Carpal bones","Deltoid","Pectoralis major","Biceps brachii","Triceps brachii","Superficial forearm flexors","Superficial forearm extensors","Brachial artery","Radial artery"] },
  "d2755d0cc8786788": { regions: {
    "Fan & Nacelle": ["Outer Fan Nacelle","Fan Nose Cone","Fan Rotor Blades","Outlet Guide Vanes"],
    "Compressors": ["Engine Core Inner Cowling","Low-Pressure Compressor (Booster)","High-Pressure Compressor"],
    "Combustion": ["Annular Combustion Chamber","Fuel Injector Nozzles"],
    "Turbines & Exhaust": ["High-Pressure Turbine","Low-Pressure Turbine","Exhaust Plug Cone"],
    "Shafts & Gearbox": ["Concentric Dual Shafts","Accessory Gearbox"] } },
};
for (const [id, m] of Object.entries(M)) {
  const reg = new Map(Object.entries(m.regions).flatMap(([r, ns]) => ns.map((n) => [n, r])));
  for (const f of [`.cache/models/${id}.json`, `.cache/models/${id}.plan.json`]) {
    if (!fs.existsSync(f)) continue;
    const j = JSON.parse(fs.readFileSync(f, "utf8"));
    let hit = 0;
    for (const p of j.parts) {
      if (reg.has(p.name)) { p.region = reg.get(p.name); hit++; } else console.log("no region", id, p.name);
      if (m.basic) p.level = m.basic.includes(p.name) ? "basic" : "advanced";
    }
    fs.writeFileSync(f, JSON.stringify(j, null, f.endsWith("plan.json") ? 2 : 0));
    console.log(f, hit, "/", j.parts.length, "basic", j.parts.filter((p) => p.level === "basic").length);
    if (!f.endsWith("plan.json")) fs.copyFileSync(f, `src/lib/anatomy/seeds3d/${id}.json`);
  }
}
