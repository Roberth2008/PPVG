import { initializeApp } from "https://www.gstatic.com/firebasejs/11.6.0/firebase-app.js";
import { getAuth, signInWithEmailAndPassword, onAuthStateChanged, signOut, sendPasswordResetEmail } from "https://www.gstatic.com/firebasejs/11.6.0/firebase-auth.js";
import { getFirestore, collection, doc, getDoc, getDocs, addDoc, setDoc, updateDoc, deleteDoc, query, where, serverTimestamp, onSnapshot, writeBatch } from "https://www.gstatic.com/firebasejs/11.6.0/firebase-firestore.js";

// Configuración de Firebase
const firebaseConfig = {
  apiKey: "AIzaSyCmlzCi-jnriEOnpApbjRP63BoCARF5ZGY",
  authDomain: "ppvg-7833f.firebaseapp.com",
  projectId: "ppvg-7833f",
  storageBucket: "ppvg-7833f.firebasestorage.app",
  messagingSenderId: "844663862783",
  appId: "1:844663862783:web:bc8c44fbb66c692584e3ca",
  measurementId: "G-HRWH1K2NKB"
};

const REGIONS = { canas: "Cañas", nicoya: "Nicoya", liberia: "Liberia", santa_cruz: "Santa Cruz" };
const $ = id => document.getElementById(id);
let auth = null, db = null, user = null, profile = null;
let plans = [], assignments = [], tracking = [], regionalUsers = [];
let realtimeUnsubscribers = [];
let realtimeProgress = [];
const firebaseReady = Object.values(firebaseConfig).every(value => value && !value.startsWith("REEMPLAZAR"));

// ═══════════════════════════════════════════════════════════════
// GESTIÓN DINÁMICA DE ENCARGADOS / PROGRAMAS (4 PROVISIONALES)
// ═══════════════════════════════════════════════════════════════
const DEFAULT_OWNERS = [
  { id: "encargado_1", name: "PPVG · Programa Vivamos la Guanacastequidad" },
  { id: "encargado_2", name: "Coordinación Regional de Cultura y Identidad" },
  { id: "encargado_3", name: "Asesoría Pedagógica de Estudios Sociales y Cívica" },
  { id: "encargado_4", name: "Enlace Institucional de Participación Estudiantil" }
];

let ownersConfig = structuredClone(DEFAULT_OWNERS);
let editingOwnerId = null;

function sanitizeOwnersList(rawList) {
  if (!Array.isArray(rawList) || !rawList.length) return structuredClone(DEFAULT_OWNERS);
  const seen = new Set();
  const clean = [];
  rawList.forEach((item, idx) => {
    if (!item) return;
    const name = String(typeof item === "string" ? item : (item.name || "")).trim();
    if (!name || seen.has(name.toLowerCase())) return;
    seen.add(name.toLowerCase());
    clean.push({
      id: String(item.id || `encargado_${idx + 1}_${Date.now().toString(36)}`),
      name
    });
  });
  return clean.length ? clean : structuredClone(DEFAULT_OWNERS);
}

async function saveOwnersConfig() {
  ownersConfig = sanitizeOwnersList(ownersConfig);
  localStorage.setItem("ppvg_owners_config", JSON.stringify(ownersConfig));
  renderAdminOwnersManager();
  renderPlanOwnerSelect();
  renderTrackingModuleFilter();
  if (db && profile?.role === "admin") {
    try {
      await setDoc(doc(db, "ppvgSettings", "owners"), {
        owners: ownersConfig,
        updatedAt: serverTimestamp(),
        updatedBy: user?.uid || "admin"
      });
    } catch (error) {
      console.warn("Guardado local aplicado; revise permisos de ppvgSettings en Firestore:", error);
      showToast("Guardado localmente. Verifique reglas de ppvgSettings en Firestore.");
    }
  }
}

async function loadOwnersConfig() {
  try {
    const cached = localStorage.getItem("ppvg_owners_config");
    if (cached) ownersConfig = sanitizeOwnersList(JSON.parse(cached));
  } catch {}

  if (db) {
    try {
      const snap = await getDoc(doc(db, "ppvgSettings", "owners"));
      if (snap.exists() && Array.isArray(snap.data().owners)) {
        ownersConfig = sanitizeOwnersList(snap.data().owners);
        localStorage.setItem("ppvg_owners_config", JSON.stringify(ownersConfig));
      } else if (profile?.role === "admin") {
        await setDoc(doc(db, "ppvgSettings", "owners"), {
          owners: ownersConfig,
          updatedAt: serverTimestamp(),
          updatedBy: user?.uid || "admin"
        });
      }
    } catch (error) {
      console.warn("Usando encargados por defecto/local:", error);
    }
  }
  renderAdminOwnersManager();
  renderPlanOwnerSelect();
  renderTrackingModuleFilter();
}

function renderPlanOwnerSelect(selectedValue = null) {
  const select = $("planModule");
  if (!select) return;
  const current = selectedValue !== null ? selectedValue : select.value;
  const options = ownersConfig.map(o => `<option value="${escapeHTML(o.name)}">${escapeHTML(o.name)}</option>`);
  if (current && !ownersConfig.some(o => o.name === current)) {
    options.unshift(`<option value="${escapeHTML(current)}">${escapeHTML(current)} (anterior)</option>`);
  }
  select.innerHTML = options.join("");
  if (current) select.value = current;
  else if (ownersConfig.length) select.value = ownersConfig[0].name;
}

function renderTrackingModuleFilter() {
  const moduleSelect = $("moduleFilter");
  if (!moduleSelect) return;
  const currentModule = moduleSelect.value || "all";
  const fromTracking = tracking.map(row => row.module).filter(Boolean);
  const fromOwners = ownersConfig.map(o => o.name);
  const allModules = [...new Set([...fromOwners, ...fromTracking])];
  moduleSelect.innerHTML = '<option value="all">Todos los encargados</option>' +
    allModules.map(m => `<option value="${escapeHTML(m)}">${escapeHTML(m)}</option>`).join("");
  if (currentModule === "all" || allModules.includes(currentModule)) {
    moduleSelect.value = currentModule;
  } else {
    moduleSelect.value = "all";
  }
}

async function propagateOwnerRenameInFirestore(oldName, newName) {
  if (!db || profile?.role !== "admin" || !oldName || !newName || oldName === newName) return;
  try {
    const batch = writeBatch(db);
    let ops = 0;
    plans.filter(p => (p.module || "") === oldName).forEach(p => {
      batch.update(doc(db, "ppvgPlans", p.id), { module: newName, updatedAt: serverTimestamp() });
      ops++;
    });
    assignments.filter(a => (a.module || "") === oldName).forEach(a => {
      batch.update(doc(db, "ppvgAssignments", a.id), { module: newName, updatedAt: serverTimestamp() });
      ops++;
    });
    if (ops > 0) await batch.commit();
  } catch (err) {
    console.warn("No se pudo propagar el renombre del encargado en registros existentes:", err);
  }
}

function renderAdminOwnersManager() {
  const container = $("adminOwnersList");
  if (!container) return;

  container.innerHTML = ownersConfig.map((owner, index) => {
    const isEditing = editingOwnerId === owner.id;
    const assignedTasksCount = plans.filter(p => (p.module || "") === owner.name).length;

    if (isEditing) {
      return `
        <div class="admin-owner-item">
          <div class="owner-inline-edit">
            <input type="text" id="editOwnerInput_${escapeHTML(owner.id)}" value="${escapeHTML(owner.name)}" placeholder="Nombre del encargado" maxlength="140">
            <button type="button" class="inline-save-btn" data-save-owner="${escapeHTML(owner.id)}">Guardar</button>
            <button type="button" class="inline-cancel-btn" data-cancel-owner>Cancelar</button>
          </div>
        </div>
      `;
    }

    return `
      <div class="admin-owner-item">
        <div class="admin-owner-info">
          <span class="owner-avatar-badge">0${index + 1}</span>
          <div>
            <b>${escapeHTML(owner.name)}</b>
            <small>${assignedTasksCount} ${assignedTasksCount === 1 ? "tarea asociada" : "tareas asociadas"} · Sincronizado en vivo</small>
          </div>
        </div>
        <div class="admin-owner-controls">
          <button type="button" class="owner-edit-btn" data-edit-owner="${escapeHTML(owner.id)}" title="Editar nombre del encargado" aria-label="Editar ${escapeHTML(owner.name)}">✎</button>
          <button type="button" class="field-delete-btn" data-delete-owner="${escapeHTML(owner.id)}" title="Eliminar encargado" aria-label="Eliminar ${escapeHTML(owner.name)}">🗑</button>
        </div>
      </div>
    `;
  }).join("");

  container.querySelectorAll("[data-edit-owner]").forEach(btn => {
    btn.addEventListener("click", () => {
      editingOwnerId = btn.dataset.editOwner;
      renderAdminOwnersManager();
      const input = $(`editOwnerInput_${editingOwnerId}`);
      if (input) { input.focus(); input.select(); }
    });
  });

  container.querySelectorAll("[data-cancel-owner]").forEach(btn => {
    btn.addEventListener("click", () => {
      editingOwnerId = null;
      renderAdminOwnersManager();
    });
  });

  container.querySelectorAll("[data-save-owner]").forEach(btn => {
    btn.addEventListener("click", async () => {
      const id = btn.dataset.saveOwner;
      const input = $(`editOwnerInput_${id}`);
      const nextName = input ? input.value.trim() : "";
      if (!nextName) { showToast("El nombre del encargado no puede estar vacío."); return; }
      const target = ownersConfig.find(o => o.id === id);
      if (!target) return;
      const duplicate = ownersConfig.some(o => o.id !== id && o.name.toLowerCase() === nextName.toLowerCase());
      if (duplicate) { showToast("Ya existe otro encargado con ese nombre."); return; }

      const oldName = target.name;
      target.name = nextName;
      editingOwnerId = null;
      await saveOwnersConfig();
      await propagateOwnerRenameInFirestore(oldName, nextName);
      showToast(`Encargado actualizado a "${nextName}".`);
    });
  });

  container.querySelectorAll("[data-delete-owner]").forEach(btn => {
    btn.addEventListener("click", async () => {
      if (ownersConfig.length <= 1) {
        showToast("Debe existir al menos un encargado en la plataforma.");
        return;
      }
      const id = btn.dataset.deleteOwner;
      const target = ownersConfig.find(o => o.id === id);
      if (!target) return;
      if (!confirm(`¿Desea eliminar al encargado "${target.name}"?`)) return;
      ownersConfig = ownersConfig.filter(o => o.id !== id);
      if (editingOwnerId === id) editingOwnerId = null;
      await saveOwnersConfig();
      showToast(`Encargado "${target.name}" eliminado.`);
    });
  });
}

$("addOwnerForm")?.addEventListener("submit", async event => {
  event.preventDefault();
  if (profile?.role !== "admin") return;
  const input = $("newOwnerName");
  const name = input.value.trim();
  if (!name) return;
  if (ownersConfig.some(o => o.name.toLowerCase() === name.toLowerCase())) {
    showToast("Ese encargado ya está registrado.");
    return;
  }
  ownersConfig.push({
    id: `encargado_${Date.now().toString(36)}`,
    name
  });
  input.value = "";
  await saveOwnersConfig();
  showToast(`Encargado "${name}" agregado y sincronizado.`);
});

// ═══════════════════════════════════════════════════════════════
// CONFIGURACIÓN DE CAMPOS DE INGRESO DE DATOS PPVG
// ═══════════════════════════════════════════════════════════════
const CORE_LOCKED_KEYS = ["area", "activity", "objective"];

const DEFAULT_FORM_FIELDS = [
  { key: "area", label: "Área estratégica del POA regional", type: "text", section: "strategic", wide: false, required: true, enabled: true, locked: true, isCustom: false, placeholder: "Escriba el área estratégica" },
  { key: "activity", label: "Actividad", type: "textarea", section: "programming", wide: true, required: true, enabled: true, locked: true, isCustom: false, placeholder: "Describa claramente la actividad que se llevará a cabo" },
  { key: "objective", label: "Objetivo específico o del producto", type: "textarea", section: "strategic", wide: true, required: true, enabled: true, locked: true, isCustom: false, placeholder: "Indique el resultado específico que se espera alcanzar" },
  { key: "strategic", label: "Objetivos estratégicos", type: "textarea", section: "strategic", wide: false, required: false, enabled: true, locked: false, isCustom: false, placeholder: "Describa los objetivos relacionados" },
  { key: "strategicIndicator", label: "Indicador estratégico", type: "textarea", section: "strategic", wide: false, required: false, enabled: true, locked: false, isCustom: false, placeholder: "Indicador estratégico" },
  { key: "indicator", label: "Indicador", type: "textarea", section: "strategic", wide: false, required: false, enabled: true, locked: false, isCustom: false, placeholder: "¿Cómo se medirá el cumplimiento?" },
  { key: "goal", label: "Meta numérica", type: "number", section: "programming", wide: false, required: false, enabled: true, locked: false, isCustom: false, placeholder: "0" },
  { key: "quantity", label: "Cantidad de actividades", type: "number", section: "programming", wide: false, required: true, enabled: true, locked: false, isCustom: false, placeholder: "1" },
  { key: "period", label: "Período de ejecución", type: "text", section: "programming", wide: false, required: false, enabled: true, locked: false, isCustom: false, placeholder: "Ej. Febrero – diciembre" },
  { key: "responsible", label: "Personas responsables", type: "text", section: "programming", wide: false, required: false, enabled: true, locked: false, isCustom: false, placeholder: "Nombre de las personas responsables" }
];

let formFieldsConfig = structuredClone(DEFAULT_FORM_FIELDS);
let editingFieldKey = null;

function getFieldLabel(key, fallback = "") {
  const found = formFieldsConfig.find(f => f.key === key);
  return found?.label || fallback || key;
}

function sanitizeFieldsList(rawList) {
  if (!Array.isArray(rawList) || !rawList.length) return structuredClone(DEFAULT_FORM_FIELDS);
  const map = new Map();
  DEFAULT_FORM_FIELDS.filter(f => CORE_LOCKED_KEYS.includes(f.key)).forEach(core => {
    const incoming = rawList.find(item => item && item.key === core.key);
    map.set(core.key, {
      ...core,
      label: String(incoming?.label || core.label).trim() || core.label,
      enabled: true,
      locked: true,
      isCustom: false
    });
  });
  rawList.forEach(item => {
    if (!item || !item.key || CORE_LOCKED_KEYS.includes(item.key)) return;
    const baseDefault = DEFAULT_FORM_FIELDS.find(d => d.key === item.key);
    const cleanLabel = String(item.label || baseDefault?.label || item.key).trim();
    map.set(item.key, {
      key: String(item.key),
      label: cleanLabel || baseDefault?.label || item.key,
      type: ["text", "textarea", "number"].includes(item.type) ? item.type : (baseDefault?.type || "text"),
      section: ["strategic", "programming"].includes(item.section) ? item.section : (baseDefault?.section || "strategic"),
      wide: item.type === "textarea" ? true : Boolean(item.wide ?? baseDefault?.wide),
      required: Boolean(item.required ?? baseDefault?.required ?? false),
      enabled: item.enabled !== false,
      locked: false,
      isCustom: baseDefault ? false : true,
      placeholder: String(item.placeholder || baseDefault?.placeholder || `Ingrese ${cleanLabel || "el valor"}`)
    });
  });
  return Array.from(map.values());
}

async function saveFormFieldsConfig() {
  formFieldsConfig = sanitizeFieldsList(formFieldsConfig);
  localStorage.setItem("ppvg_form_fields_config", JSON.stringify(formFieldsConfig));
  renderAdminFieldsManager();
  renderDynamicPlanFormFields();
  renderPlans();
  if (db && profile?.role === "admin") {
    try {
      await setDoc(doc(db, "ppvgSettings", "formFields"), {
        fields: formFieldsConfig,
        updatedAt: serverTimestamp(),
        updatedBy: user?.uid || "admin"
      });
    } catch (error) {
      console.warn("Guardado local aplicado; revise permisos de ppvgSettings en Firestore:", error);
    }
  }
}

async function loadFormFieldsConfig() {
  try {
    const localCached = localStorage.getItem("ppvg_form_fields_config");
    if (localCached) formFieldsConfig = sanitizeFieldsList(JSON.parse(localCached));
  } catch {}
  if (db) {
    try {
      const snap = await getDoc(doc(db, "ppvgSettings", "formFields"));
      if (snap.exists() && Array.isArray(snap.data().fields)) {
        formFieldsConfig = sanitizeFieldsList(snap.data().fields);
        localStorage.setItem("ppvg_form_fields_config", JSON.stringify(formFieldsConfig));
      }
    } catch (error) {
      console.warn("Usando configuración de campos por defecto/local:", error);
    }
  }
  renderAdminFieldsManager();
  renderDynamicPlanFormFields();
}

function renderAdminFieldsManager() {
  const container = $("adminFieldsList");
  if (!container) return;
  const typeNames = { text: "Texto corto", textarea: "Párrafo", number: "Numérico" };
  const sectionNames = { strategic: "02 · Planeamiento estratégico", programming: "03 · Programación" };

  container.innerHTML = formFieldsConfig.map(field => {
    const isCore = CORE_LOCKED_KEYS.includes(field.key) || field.locked;
    const isEditing = editingFieldKey === field.key;

    if (isEditing) {
      return `
        <div class="admin-field-item ${field.enabled ? "" : "is-disabled"} ${isCore ? "is-locked" : ""}">
          <div class="field-inline-edit">
            <input type="text" id="editFieldInput_${escapeHTML(field.key)}" value="${escapeHTML(field.label)}" placeholder="Título del campo" maxlength="120">
            <button type="button" class="inline-save-btn" data-save-field-title="${escapeHTML(field.key)}">Guardar</button>
            <button type="button" class="inline-cancel-btn" data-cancel-field-title>Cancelar</button>
          </div>
        </div>
      `;
    }

    return `
      <div class="admin-field-item ${field.enabled ? "" : "is-disabled"} ${isCore ? "is-locked" : ""}">
        <div class="admin-field-info">
          <div class="admin-field-title">
            <b>${escapeHTML(field.label)}</b>
            ${isCore ? '<span class="field-badge-core">🔒 Obligatorio</span>' : (field.isCustom ? '<span class="field-badge-custom">Personalizado</span>' : '')}
          </div>
          <span class="admin-field-meta">${typeNames[field.type] || "Texto"} · ${sectionNames[field.section] || "Formulario"} · Estado: <strong>${field.enabled ? "Activo" : "Inactivo"}</strong></span>
        </div>
        <div class="admin-field-controls">
          <button type="button" class="field-edit-btn" data-edit-field-title="${escapeHTML(field.key)}" title="Editar título del campo" aria-label="Editar título de ${escapeHTML(field.label)}">✎</button>
          <label class="field-switch" title="${isCore ? "Este campo principal no se puede desactivar" : "Activar o desactivar campo"}">
            <input type="checkbox" data-toggle-field="${escapeHTML(field.key)}" ${field.enabled ? "checked" : ""} ${isCore ? "disabled" : ""}>
            <span class="field-slider"></span>
          </label>
          ${isCore
            ? '<span class="field-lock-icon" title="Campo protegido del sistema">🔒</span>'
            : `<button type="button" class="field-delete-btn" data-delete-field="${escapeHTML(field.key)}" title="Eliminar campo" aria-label="Eliminar ${escapeHTML(field.label)}">🗑</button>`
          }
        </div>
      </div>
    `;
  }).join("");

  container.querySelectorAll("[data-edit-field-title]").forEach(btn => {
    btn.addEventListener("click", () => {
      editingFieldKey = btn.dataset.editFieldTitle;
      renderAdminFieldsManager();
      const input = $(`editFieldInput_${editingFieldKey}`);
      if (input) { input.focus(); input.select(); }
    });
  });

  container.querySelectorAll("[data-cancel-field-title]").forEach(btn => {
    btn.addEventListener("click", () => {
      editingFieldKey = null;
      renderAdminFieldsManager();
    });
  });

  container.querySelectorAll("[data-save-field-title]").forEach(btn => {
    btn.addEventListener("click", async () => {
      const key = btn.dataset.saveFieldTitle;
      const input = $(`editFieldInput_${key}`);
      const nextLabel = input ? input.value.trim() : "";
      if (!nextLabel) {
        showToast("El título del campo no puede quedar vacío.");
        return;
      }
      const target = formFieldsConfig.find(f => f.key === key);
      if (!target) return;
      const duplicate = formFieldsConfig.some(f => f.key !== key && f.label.toLowerCase() === nextLabel.toLowerCase());
      if (duplicate) {
        showToast("Ya existe otro campo con ese mismo título.");
        return;
      }
      target.label = nextLabel;
      if (target.isCustom) {
        target.placeholder = `Ingrese ${nextLabel.toLowerCase()}`;
      }
      editingFieldKey = null;
      await saveFormFieldsConfig();
      showToast(`Título actualizado a "${nextLabel}" y sincronizado en vivo.`);
    });
  });

  container.querySelectorAll("[data-toggle-field]").forEach(input => {
    input.addEventListener("change", async () => {
      const key = input.dataset.toggleField;
      if (CORE_LOCKED_KEYS.includes(key)) { input.checked = true; return; }
      const target = formFieldsConfig.find(f => f.key === key);
      if (!target) return;
      target.enabled = input.checked;
      await saveFormFieldsConfig();
      showToast(`Campo "${target.label}" ${target.enabled ? "activado" : "desactivado"}.`);
    });
  });

  container.querySelectorAll("[data-delete-field]").forEach(btn => {
    btn.addEventListener("click", async () => {
      const key = btn.dataset.deleteField;
      if (CORE_LOCKED_KEYS.includes(key)) {
        showToast("Los 3 campos principales no pueden eliminarse.");
        return;
      }
      const target = formFieldsConfig.find(f => f.key === key);
      if (!target) return;
      if (!confirm(`¿Desea eliminar el campo "${target.label}" del formulario PPVG?`)) return;
      formFieldsConfig = formFieldsConfig.filter(f => f.key !== key);
      if (editingFieldKey === key) editingFieldKey = null;
      await saveFormFieldsConfig();
      showToast(`Campo "${target.label}" eliminado.`);
    });
  });
}

$("addFieldForm")?.addEventListener("submit", async event => {
  event.preventDefault();
  if (profile?.role !== "admin") return;
  const labelInput = $("newFieldLabel");
  const typeInput = $("newFieldType");
  const sectionInput = $("newFieldSection");
  const label = labelInput.value.trim();
  if (!label) return;

  const exists = formFieldsConfig.some(f => f.label.toLowerCase() === label.toLowerCase());
  if (exists) {
    showToast("Ya existe un campo con ese nombre.");
    return;
  }

  const slug = label.toLowerCase()
    .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
  const key = `custom_${slug || "campo"}_${Date.now().toString(36)}`;
  const type = typeInput.value;

  formFieldsConfig.push({
    key,
    label,
    type,
    section: sectionInput.value,
    wide: type === "textarea",
    required: false,
    enabled: true,
    locked: false,
    isCustom: true,
    placeholder: `Ingrese ${label.toLowerCase()}`
  });

  labelInput.value = "";
  await saveFormFieldsConfig();
  showToast(`Campo "${label}" agregado y activado.`);
});

function renderDynamicPlanFormFields(currentValues = {}) {
  const strategicGrid = $("dynamicStrategicGrid");
  const programmingGrid = $("dynamicProgrammingGrid");
  if (!strategicGrid || !programmingGrid) return;

  const activeFields = formFieldsConfig.filter(f => f.enabled || CORE_LOCKED_KEYS.includes(f.key));
  const strategicFields = activeFields.filter(f => f.section === "strategic");
  const programmingFields = activeFields.filter(f => f.section === "programming");

  $("sectionStrategicFields")?.classList.toggle("hide", strategicFields.length === 0);
  $("sectionProgrammingFields")?.classList.toggle("hide", programmingFields.length === 0);

  const buildFieldHTML = field => {
    const val = currentValues[field.key] ?? (field.key === "quantity" ? 1 : (field.key === "goal" ? 0 : ""));
    const wideClass = (field.wide || field.type === "textarea") ? ' class="wide"' : "";
    const reqAttr = (field.required || CORE_LOCKED_KEYS.includes(field.key)) ? " required" : "";
    const phAttr = field.placeholder ? ` placeholder="${escapeHTML(field.placeholder)}"` : "";

    if (field.type === "textarea") {
      return `<label${wideClass}>${escapeHTML(field.label)}<textarea id="dyn_${escapeHTML(field.key)}" data-field-key="${escapeHTML(field.key)}" rows="3"${phAttr}${reqAttr}>${escapeHTML(val)}</textarea></label>`;
    }
    if (field.type === "number") {
      return `<label${wideClass}>${escapeHTML(field.label)}<input id="dyn_${escapeHTML(field.key)}" data-field-key="${escapeHTML(field.key)}" type="number" min="0" step="1" value="${escapeHTML(val)}"${phAttr}${reqAttr}></label>`;
    }
    return `<label${wideClass}>${escapeHTML(field.label)}<input id="dyn_${escapeHTML(field.key)}" data-field-key="${escapeHTML(field.key)}" type="text" value="${escapeHTML(val)}"${phAttr}${reqAttr}></label>`;
  };

  strategicGrid.innerHTML = strategicFields.map(buildFieldHTML).join("");
  programmingGrid.innerHTML = programmingFields.map(buildFieldHTML).join("");
}

// ═══════════════════════════════════════════════════════════════
// AUTENTICACIÓN E INICIALIZACIÓN FIREBASE
// ═══════════════════════════════════════════════════════════════
if (location.protocol === "file:") {
  $("loginMsg").textContent = "Esta aplicación debe abrirse desde un servidor local (por ejemplo, Live Server), no directamente como archivo.";
} else if (firebaseReady) {
  const app = initializeApp(firebaseConfig);
  auth = getAuth(app);
  db = getFirestore(app);
  onAuthStateChanged(auth, async authenticatedUser => {
    user = authenticatedUser;
    if (!user) { stopRealtimeSync(); profile = null; showLogin(); return; }
    try {
      const profileSnapshot = await getDoc(doc(db, "users", user.uid));
      if (!profileSnapshot.exists()) throw new Error(`No existe users/${user.uid}. Cree el perfil de esta cuenta en Firestore.`);
      profile = profileSnapshot.data();
      if (!['admin', 'regional'].includes(profile.role)) throw new Error('El campo role debe ser "admin" o "regional".');
      if (profile.role === 'regional' && !Object.keys(REGIONS).includes(profile.region)) {
        throw new Error('El perfil regional debe tener region: canas, nicoya, liberia o santa_cruz.');
      }
      await startApp();
    } catch (error) {
      showLogin();
      $("loginMsg").textContent = error.message;
      await signOut(auth);
    }
  });
} else {
  $("loginMsg").textContent = "Configure firebaseConfig en script.js para habilitar el acceso.";
}

function showLogin() { $("login").classList.remove("hide"); $("application").classList.add("hide"); }
function showApp() { $("login").classList.add("hide"); $("application").classList.remove("hide"); }

$("loginForm").addEventListener("submit", async event => {
  event.preventDefault();
  if (!auth) {
    $("loginMsg").textContent = location.protocol === "file:" ? "Abra la aplicación mediante un servidor local (Live Server)." : "Firebase no está inicializado. Revise la configuración y recargue la página.";
    return;
  }
  const button = event.submitter || event.currentTarget.querySelector("button[type=submit]") || event.currentTarget.querySelector("button");
  const originalHTML = button.innerHTML;
  button.disabled = true;
  button.innerHTML = "<span>Validando acceso...</span><b>⟳</b>";
  $("loginMsg").textContent = "";
  try { await signInWithEmailAndPassword(auth, $("email").value.trim(), $("password").value); }
  catch (error) {
    $("loginMsg").textContent = ({
      "auth/invalid-credential": "Correo o contraseña incorrectos.",
      "auth/too-many-requests": "Demasiados intentos. Espere e inténtelo nuevamente.",
      "auth/network-request-failed": "No se pudo conectar a Firebase."
    })[error.code] || "No fue posible iniciar sesión.";
  } finally {
    button.disabled = false;
    button.innerHTML = originalHTML;
  }
});

async function startApp() {
  showApp();
  applySettings();
  await Promise.all([loadFormFieldsConfig(), loadOwnersConfig()]);
  const name = profile.displayName || user.email?.split("@")[0] || "Usuario";
  const initials = name.split(/[ ._-]/).filter(Boolean).slice(0, 2).map(part => part[0].toUpperCase()).join("") || "U";
  $("accountName").textContent = name;
  $("accountRole").textContent = profile.role === "admin" ? "Administración" : `Dirección Regional de ${REGIONS[profile.region]}`;
  ["avatar", "headAvatar"].forEach(id => $(id).textContent = initials);
  const regionLabel = profile.role === "admin" ? "Todas las Direcciones Regionales" : `Dirección Regional de ${REGIONS[profile.region]}`;
  $("settingsAccountName").textContent = name;
  $("settingsAccountEmail").textContent = user.email || "Correo no disponible";
  $("settingsAccountRole").textContent = profile.role === "admin" ? "Administración PPVG" : "Cuenta regional";
  $("settingsAccountRegion").textContent = regionLabel;
  $("settingHomePage").querySelector('option[value="admin"]').hidden = profile.role !== "admin";
  loadSettingsControls();

  $("dateNow").textContent = new Date().toLocaleDateString("es-CR", { year: "numeric", month: "long", day: "numeric" });
  const isAdmin = profile.role === "admin";
  document.querySelectorAll(".admin-only").forEach(element => element.classList.toggle("hide", !isAdmin));
  if (isAdmin) {
    await loadRegionalUsers();
    $("regionFilter").disabled = false;
    $("regionFilter").innerHTML = '<option value="all">Todas las direcciones</option>' + Object.entries(REGIONS).map(([key, label]) => `<option value="${key}">${label}</option>`).join("");
    $("regionFilter").value = "all";
    $("trackingSubtitle").textContent = "Vista consolidada de los avances de las cuatro Direcciones Regionales.";
  } else {
    $("regionFilter").innerHTML = `<option value="${profile.region}">${REGIONS[profile.region]}</option>`;
    $("regionFilter").value = profile.region;
    $("regionFilter").disabled = true;
    $("trackingSubtitle").textContent = `Tareas asignadas a la Dirección Regional de ${REGIONS[profile.region]}.`;
  }
  $("headAccountName").textContent = name;
  $("headAccountRole").textContent = profile.role === "admin" ? "Administración" : `Dirección Regional de ${REGIONS[profile.region]}`;
  $("headProfileButton").disabled = profile.role !== "admin";
  $("headProfileButton").setAttribute("aria-label", profile.role === "admin" ? "Abrir ajustes de administración" : "Cuenta actual");
  const preferredPage = getUserSettings().homePage || "home";
  navigate(["admin", "settings"].includes(preferredPage) && !isAdmin ? "home" : preferredPage);
  await loadAll();
  startRealtimeSync();
  if (isAdmin) renderAdminPanel();
}

const DEFAULT_SETTINGS = { density: "comfortable", textSize: "normal", homePage: "home" };
function settingsStorageKey() { return `ppvg_preferences_${user?.uid || "guest"}`; }
function getUserSettings() {
  try { return { ...DEFAULT_SETTINGS, ...JSON.parse(localStorage.getItem(settingsStorageKey()) || "{}") }; }
  catch { return { ...DEFAULT_SETTINGS }; }
}
function saveUserSettings(patch) {
  const next = { ...getUserSettings(), ...patch };
  localStorage.setItem(settingsStorageKey(), JSON.stringify(next));
  applySettings(next);
  return next;
}
function applySettings(settings = getUserSettings()) {
  document.body.classList.toggle("ppvg-compact", settings.density === "compact");
  document.body.classList.toggle("ppvg-large-text", settings.textSize === "large");
}
function loadSettingsControls() {
  const settings = getUserSettings();
  $("settingDensity").value = settings.density;
  $("settingTextSize").value = settings.textSize;
  $("settingHomePage").value = settings.homePage;
  applySettings(settings);
}
$("settingDensity").addEventListener("change", event => { saveUserSettings({ density: event.target.value }); showToast("Densidad de interfaz actualizada."); });
$("settingTextSize").addEventListener("change", event => { saveUserSettings({ textSize: event.target.value }); showToast("Tamaño de texto actualizado."); });
$("settingHomePage").addEventListener("change", event => { saveUserSettings({ homePage: event.target.value }); showToast("Página inicial guardada para el próximo ingreso."); });
$("settingsResetPreferences").addEventListener("click", () => {
  localStorage.removeItem(settingsStorageKey()); loadSettingsControls(); showToast("Se restablecieron las preferencias de esta cuenta.");
});
$("settingsResetPassword").addEventListener("click", async () => {
  if (!user?.email) { showToast("La cuenta no tiene un correo disponible."); return; }
  const button = $("settingsResetPassword"); button.disabled = true;
  try { await sendPasswordResetEmail(auth, user.email); showToast(`Enviamos instrucciones a ${user.email}.`); }
  catch (error) { console.error(error); showToast(error.code === "auth/too-many-requests" ? "Demasiados intentos. Inténtalo más tarde." : "No se pudo enviar el correo de recuperación."); }
  finally { button.disabled = false; }
});
$("settingsRefreshData").addEventListener("click", async () => {
  const button = $("settingsRefreshData"); button.disabled = true;
  try { await loadAll(); $("settingsLastSync").textContent = new Date().toLocaleTimeString("es-CR", {hour:"2-digit", minute:"2-digit"}); showToast("Se consultaron nuevamente los datos de Firestore."); }
  catch (error) { console.error(error); showToast("No fue posible actualizar los datos."); }
  finally { button.disabled = false; }
});
$("settingsLogout").addEventListener("click", () => $("logout").click());
$("settingsGoAdmin").addEventListener("click", () => navigate("admin"));
function updateSyncStatus(state, message = "") {
  const dot = $("settingsSyncDot"); if (!dot) return;
  dot.classList.toggle("is-error", state === "error");
  dot.classList.toggle("is-live", state === "live");
  $("settingsSyncTitle").textContent = state === "live" ? "Sincronización activa" : state === "error" ? "Problema de sincronización" : "Conectando…";
  $("settingsSyncDescription").textContent = message || (state === "live" ? "Firestore está enviando actualizaciones automáticamente." : state === "error" ? "Revise la conexión y los permisos de Firestore." : "Esperando confirmación de Firestore.");
  if (state === "live") $("settingsLastSync").textContent = new Date().toLocaleTimeString("es-CR", {hour:"2-digit", minute:"2-digit"});
}

function scrollToTopOnTabChange(targetPage) {
  try { window.scrollTo({ top: 0, left: 0, behavior: "instant" }); }
  catch { window.scrollTo(0, 0); }
  document.documentElement.scrollTop = 0;
  document.body.scrollTop = 0;
  const mainEl = document.querySelector("main");
  if (mainEl) mainEl.scrollTop = 0;
  const contentEl = document.querySelector(".content");
  if (contentEl) contentEl.scrollTop = 0;
  if (targetPage) targetPage.scrollTop = 0;
  document.querySelectorAll(".planning-sheet-wrap").forEach(wrap => { wrap.scrollTop = 0; });
}

function navigate(page) {
  if (["admin", "settings"].includes(page) && profile?.role !== "admin") page = "home";
  document.querySelectorAll(".page").forEach(element => element.classList.remove("active"));
  const target = $("page-" + page); if (!target) return; target.classList.add("active");
  document.querySelectorAll(".nav").forEach(button => {
    const active = button.dataset.page === page;
    button.classList.toggle("active", active);
    if (active) button.setAttribute("aria-current", "page"); else button.removeAttribute("aria-current");
  });
  $("crumb").textContent = ({ home: "Inicio", plans: "PPVG", tracking: "Seguimiento de PPVG", settings: "Ajustes", admin: "Administración" })[page];
  if (page === "admin" && profile?.role === "admin") {
    renderAdminOwnersManager();
    renderAdminFieldsManager();
  }
  setSidebarOpen(false);
  scrollToTopOnTabChange(target);
  requestAnimationFrame(() => scrollToTopOnTabChange(target));
}
document.querySelectorAll(".nav").forEach(button => button.addEventListener("click", () => navigate(button.dataset.page)));
document.querySelectorAll("[data-go]").forEach(button => button.addEventListener("click", () => navigate(button.dataset.go)));
$("headProfileButton").addEventListener("click", () => { if (profile?.role === "admin") navigate("settings"); });
$("adminGoPlans")?.addEventListener("click", () => navigate("plans"));
$("adminGoTracking")?.addEventListener("click", () => navigate("tracking"));
$("adminRefresh")?.addEventListener("click", () => { loadAll().then(() => showToast("Datos sincronizados.")); });
$("adminExportCsv")?.addEventListener("click", exportAdminCsv);
$("adminBackupJson")?.addEventListener("click", exportAdminJson);
function setSidebarOpen(open) {
  $("sidebar").classList.toggle("open", open);
  $("sidebarBackdrop").classList.toggle("visible", open);
  $("menu").setAttribute("aria-expanded", String(open));
  $("menu").setAttribute("aria-label", open ? "Cerrar menú de navegación" : "Abrir menú de navegación");
  document.body.classList.toggle("sidebar-is-open", open);
}
$("menu").onclick = () => setSidebarOpen(!$("sidebar").classList.contains("open"));
$("sidebarBackdrop").onclick = () => setSidebarOpen(false);
document.addEventListener("keydown", event => { if (event.key === "Escape") setSidebarOpen(false); });
window.addEventListener("resize", () => { if (window.innerWidth > 760) setSidebarOpen(false); });
$("logout").onclick = async () => {
  stopRealtimeSync();
  if ($("regionFilter")) { $("regionFilter").disabled = false; $("regionFilter").value = "all"; }
  if ($("moduleFilter")) $("moduleFilter").value = "all";
  const search = $("trackingSearch"); if (search) search.value = "";
  await signOut(auth);
};
document.querySelectorAll("[data-close]").forEach(button => button.addEventListener("click", () => button.closest(".modal").classList.add("hide")));
document.addEventListener("keydown", event => { if (event.key === "Escape") document.querySelectorAll(".modal:not(.hide)").forEach(modal => modal.classList.add("hide")); });

function escapeHTML(value) {
  return String(value ?? "").replace(/[&<>"']/g, character => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]);
}
function showToast(message) {
  $("toast").textContent = message; $("toast").classList.add("show");
  setTimeout(() => $("toast").classList.remove("show"), 3200);
}
function assignmentId(planId, region) { return `${planId}_${region}`; }

async function loadRegionalUsers() {
  // El directorio se obtiene directamente de Firestore; no depende de Cloud Functions.
  // Se conserva porque el formulario de tareas lo utiliza para asignar responsables específicos.
  try {
    if (!db || profile?.role !== "admin") {
      regionalUsers = [];
      return;
    }
    const snapshot = await getDocs(collection(db, "users"));
    regionalUsers = snapshot.docs
      .map(item => ({ id: item.id, ...item.data() }))
      .filter(item => String(item.role || "").trim().toLowerCase() === "regional")
      .sort((a, b) => String(a.region || "").localeCompare(String(b.region || "")) ||
        String(a.displayName || a.name || "").localeCompare(String(b.displayName || b.name || "")));
  } catch (error) {
    console.error("No se pudo cargar el directorio regional desde Firestore:", error);
    regionalUsers = [];
  }
}

async function loadAll() {
  try {
    const [planSnapshot, assignmentSnapshot] = await Promise.all([
      getDocs(collection(db, "ppvgPlans")),
      profile.role === "admin"
        ? getDocs(collection(db, "ppvgAssignments"))
        : getDocs(query(collection(db, "ppvgAssignments"), where("region", "==", profile.region)))
    ]);
    plans = planSnapshot.docs.map(item => ({ id: item.id, ...item.data() }));
    assignments = assignmentSnapshot.docs.map(item => ({ id: item.id, ...item.data() }));
    renderPlans();
    await loadTracking();
  } catch (error) {
    console.error(error);
    showToast("No se pudieron cargar los datos. Revise las reglas de Firestore.");
    $("plansBody").innerHTML = '<div class="empty-state"><strong>No fue posible cargar PPVG</strong><p>Verifique la conexión y las reglas de seguridad de Firestore.</p></div>';
    $("trackingBody").innerHTML = '<div class="empty-state"><strong>No fue posible cargar el seguimiento</strong><p>Verifique la conexión y los permisos de Firestore.</p></div>';
  }
}

function renderPlans() {
  const search = $("planSearch").value.toLowerCase().trim();
  const filtered = plans.filter(plan => {
    const dynamicValues = formFieldsConfig.map(f => plan[f.key]);
    return [plan.module, ...dynamicValues].some(value => String(value || "").toLowerCase().includes(search));
  });
  const colArea = getFieldLabel("area", "Área estratégica");
  const colActivity = getFieldLabel("activity", "Actividad");
  const colObjective = getFieldLabel("objective", "Objetivo / producto");

  $("planCount").textContent = `${filtered.length} ${filtered.length === 1 ? "registro" : "registros"}`;
  $("plansBody").innerHTML = filtered.length ? `<table class="planning-table compact-planning"><thead><tr><th class="row-num">#</th><th>${escapeHTML(colArea)}</th><th>${escapeHTML(colActivity)}</th><th>${escapeHTML(colObjective)}</th><th>Detalles</th></tr></thead><tbody>${filtered.map((plan,index) => `<tr class="planning-row"><td class="row-num">${index+1}</td><td class="cell-area">${escapeHTML(plan.area || "—")}<span class="sheet-module">${escapeHTML(plan.module || plan.planModule || ownersConfig[0]?.name || "PPVG")}</span></td><td class="cell-activity">${escapeHTML(plan.activity || "—")}</td><td class="cell-objective">${escapeHTML(plan.objective || "—")}</td><td class="sheet-actions"><button class="sheet-more detail-button" type="button" data-sheet-details="${escapeHTML(plan.id)}">Ver detalles</button></td></tr>`).join("")}</tbody></table>` : '<div class="empty-state"><strong>No se encontraron tareas</strong><p>Pruebe con otro término o revise la planificación registrada.</p></div>';
  document.querySelectorAll("[data-sheet-details]").forEach(button => button.addEventListener("click", () => openPlanDetails(button.dataset.sheetDetails)));
}

async function deletePlanRecord(id, drawerEl = null) {
  if (profile?.role !== "admin") {
    showToast("Solo Administración puede eliminar registros de PPVG.");
    return;
  }
  const plan = plans.find(item => item.id === id);
  if (!plan) return;
  const label = plan.activity || plan.area || "este registro PPVG";
  if (!confirm(`¿Desea eliminar permanentemente "${label}" y sus asignaciones/seguimientos asociados? Esta acción no se puede deshacer.`)) {
    return;
  }

  const deleteBtn = drawerEl?.querySelector("[data-drawer-delete]");
  if (deleteBtn) {
    deleteBtn.disabled = true;
    deleteBtn.textContent = "Eliminando...";
  }

  try {
    const relatedAssignments = assignments.filter(item => item.planId === id);
    const extraSnap = await getDocs(query(collection(db, "ppvgAssignments"), where("planId", "==", id)));
    const assignmentIds = new Set([
      ...relatedAssignments.map(a => a.id),
      ...extraSnap.docs.map(d => d.id)
    ]);

    const batch = writeBatch(db);
    assignmentIds.forEach(assignId => {
      batch.delete(doc(db, "ppvgAssignments", assignId));
      batch.delete(doc(db, "ppvgTracking", assignId));
    });
    batch.delete(doc(db, "ppvgPlans", id));
    await batch.commit();

    plans = plans.filter(item => item.id !== id);
    assignments = assignments.filter(item => item.planId !== id && !assignmentIds.has(item.id));
    tracking = tracking.filter(item => item.planId !== id && !assignmentIds.has(item.id));
    realtimeProgress = realtimeProgress.filter(item => item.planId !== id && !assignmentIds.has(item.id));

    if (drawerEl) drawerEl.classList.remove("open");
    renderPlans();
    renderTracking();
    if (profile?.role === "admin") {
      renderAdminPanel();
      renderAdminOwnersManager();
    }
    showToast("Datos de PPVG eliminados correctamente.");
  } catch (error) {
    console.error("Error al eliminar registro PPVG:", error);
    showToast(error.message || "No se pudo eliminar el registro. Revise los permisos de Firestore.");
    if (deleteBtn) {
      deleteBtn.disabled = false;
      deleteBtn.innerHTML = `<span aria-hidden="true">🗑</span><span>Eliminar PPVG</span>`;
    }
  }
}

function openPlanDetails(id) {
  const plan = plans.find(item => item.id === id); if (!plan) return;
  const regionItems = assignments.filter(item => item.planId === id);
  const regions = regionItems.map(item => REGIONS[item.region] || item.region);
  const regionTags = regions.length ? regions.map(name => `<span class="sheet-chip">${escapeHTML(name)}</span>`).join(" ") : `<span class="sheet-chip muted">Sin asignar</span>`;

  const visibleFields = formFieldsConfig.filter(f => f.enabled || (plan[f.key] !== undefined && plan[f.key] !== ""));
  const strategicFields = visibleFields.filter(f => f.section === "strategic");
  const programmingFields = visibleFields.filter(f => f.section === "programming");

  const renderFieldCards = list => list.map(f => {
    const val = plan[f.key];
    const displayVal = (val === undefined || val === null || val === "") ? "—" : val;
    return `<div class="drawer-field"><label>${escapeHTML(f.label)}</label><p>${escapeHTML(displayVal)}</p></div>`;
  }).join("");

  let drawer=document.getElementById("planDetailsDrawer"); if(!drawer){drawer=document.createElement("div");drawer.id="planDetailsDrawer";document.body.appendChild(drawer);}
  const adminFooterButtons = profile?.role === "admin"
    ? `<button class="drawer-delete-btn" type="button" data-drawer-delete="${escapeHTML(plan.id)}"><span aria-hidden="true">🗑</span><span>Eliminar PPVG</span></button><div class="drawer-footer-actions"><button class="primary" type="button" data-drawer-edit="${escapeHTML(plan.id)}">Editar planeamiento</button></div>`
    : "";
  drawer.innerHTML=`<div class="detail-backdrop" data-close-drawer></div><aside class="detail-drawer"><div class="drawer-top"><div><span class="sheet-module">${escapeHTML(plan.module || plan.planModule || ownersConfig[0]?.name || "PPVG")}</span><h2>${escapeHTML(plan.activity || "Actividad sin título")}</h2></div><button type="button" class="drawer-close" data-close-drawer aria-label="Cerrar">×</button></div><div class="drawer-content"><section class="drawer-section"><h3>Planeamiento estratégico</h3><div class="drawer-grid">${renderFieldCards(strategicFields)}</div></section><section class="drawer-section"><h3>Programación y ejecución</h3><div class="drawer-grid">${renderFieldCards(programmingFields)}</div></section><section class="drawer-section"><h3>Asignación</h3><div class="drawer-field"><label>Direcciones Regionales</label><div>${regionTags}</div></div><div class="drawer-field"><label>Personas asignadas</label><p>${escapeHTML(regionItems.flatMap(item=>item.targetUserNames||[]).filter(Boolean).join(", ") || "Asignación por Dirección Regional")}</p></div></section></div><div class="drawer-footer">${adminFooterButtons}</div></aside>`;
  drawer.classList.add("open");
  const drawerContent = drawer.querySelector(".drawer-content");
  if (drawerContent) drawerContent.scrollTop = 0;
  drawer.querySelectorAll("[data-close-drawer]").forEach(el=>el.addEventListener("click",()=>drawer.classList.remove("open")));
  const del = drawer.querySelector("[data-drawer-delete]");
  if (del) del.addEventListener("click", () => deletePlanRecord(id, drawer));
  const edit = drawer.querySelector("[data-drawer-edit]");
  if (edit) edit.addEventListener("click", () => { drawer.classList.remove("open"); editPlan(id); });
}
$("planSearch").addEventListener("input", renderPlans);

function renderRegionChoices(selected = []) {
  $("assignmentBuilder").innerHTML = Object.entries(REGIONS).map(([key, label]) => `
    <label class="region-choice"><input type="checkbox" value="${key}" ${selected.includes(key) ? "checked" : ""}><span>${label}</span></label>`).join("");
}
function resetPlanForm() {
  $("planForm").reset(); $("planId").value = "";
  renderPlanOwnerSelect(ownersConfig[0]?.name || "");
  renderDynamicPlanFormFields();
  renderRegionChoices(); renderPeopleChoices();
  $("planMsg").textContent = ""; $("planModalTitle").textContent = "Nueva tarea PPVG";
}
$("newPlan").onclick = () => { resetPlanForm(); $("planModal").classList.remove("hide"); updatePlanFormVisualProgress(); };
function normalizeAssignmentLabel(value) {
  return String(value || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

function isGenericRegionalProfile(person) {
  // La casilla de región ya incluye a toda la Dirección Regional.
  // No repetimos aquí los perfiles genéricos que representan a esa misma Dirección.
  const name = normalizeAssignmentLabel(person.displayName || person.name || "");
  const region = normalizeAssignmentLabel(REGIONS[person.region] || person.region || "");
  if (!name) return true;
  if (["cuenta regional", "perfil regional", "regional", "direccion regional"].includes(name)) return true;
  if (region && (name === `direccion regional de ${region}` || name === `direccion regional ${region}` || name === region)) return true;
  return false;
}

function renderPeopleChoices(selected = {}) {
  const box = $("peopleAssignment");
  if (!box) return;
  const checkedRegions = [...$("assignmentBuilder").querySelectorAll("input:checked")].map(input => input.value);
  if (!checkedRegions.length) {
    box.innerHTML = '<p class="people-help"></p>';
    return;uales
  }

  // Las cuentas genéricas de cada Dirección no se vuelven a mostrar como personas:
  // al marcar la región ya quedan incluidas. Aquí solo aparecen personas identificables.
  const candidates = regionalUsers.filter(person =>
    checkedRegions.includes(person.region) &&
    person.accountStatus !== "suspended" &&
    !isGenericRegionalProfile(person)
  );
  const seen = new Set();
  const relevant = candidates.filter(person => {
    const key = `${person.region}|${normalizeAssignmentLabel(person.displayName || person.name || person.email)}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });

 
  box.innerHTML = heading + relevant.map(person =>
    `<label class="person-choice"><input type="checkbox" value="${escapeHTML(person.id)}" ${selectedIds.includes(person.id) ? "checked" : ""}><span><b>${escapeHTML(person.displayName || person.name || person.email || "Persona regional")}</b><small>${escapeHTML(REGIONS[person.region] || person.region || "Dirección")}${person.email ? ` · ${escapeHTML(person.email)}` : ""}</small></span></label>`
  ).join("");
}
$("assignmentBuilder").addEventListener("change", () => { const ids = [...$("peopleAssignment").querySelectorAll("input:checked")].map(input => input.value); renderPeopleChoices({ ids }); });

function editPlan(id) {
  const plan = plans.find(item => item.id === id); if (!plan) return;
  resetPlanForm(); $("planModalTitle").textContent = "Editar tarea PPVG"; $("planId").value = id;
  renderPlanOwnerSelect(plan.module || ownersConfig[0]?.name || "");
  renderDynamicPlanFormFields(plan);
  renderRegionChoices(assignments.filter(item => item.planId === id).map(item => item.region));
  renderPeopleChoices({ ids: [...new Set(assignments.filter(item => item.planId === id).flatMap(item => item.targetUserIds || []))] });
  $("planModal").classList.remove("hide");
  updatePlanFormVisualProgress();
}

$("planForm").addEventListener("submit", async event => {
  event.preventDefault();
  const id = $("planId").value;
  const selectedRegions = [...$("assignmentBuilder").querySelectorAll("input:checked")].map(input => input.value);
  const targetUserIds = [...$("peopleAssignment").querySelectorAll("input:checked")].map(input => input.value);
  const module = $("planModule").value;
  if (!selectedRegions.length) { $("planMsg").textContent = "Seleccione al menos una Dirección Regional para dar seguimiento."; return; }

  const data = {
    module,
    updatedAt: serverTimestamp(),
    updatedBy: user.uid
  };

  document.querySelectorAll("#planForm [data-field-key]").forEach(el => {
    const key = el.dataset.fieldKey;
    const fieldDef = formFieldsConfig.find(f => f.key === key);
    if (fieldDef?.type === "number") {
      data[key] = Number(el.value || 0);
    } else {
      data[key] = el.value.trim();
    }
  });

  if (data.quantity === undefined) data.quantity = Number(data.goal || 1);
  if (data.goal === undefined) data.goal = 0;

  const button = $("savePlan");
  const originalHTML = button.innerHTML;
  button.disabled = true;
  button.innerHTML = "<span>Guardando...</span><b>⟳</b>";
  try {
    let planId = id;
    if (id) await updateDoc(doc(db, "ppvgPlans", id), data);
    else {
      const reference = await addDoc(collection(db, "ppvgPlans"), { ...data, createdAt: serverTimestamp(), createdBy: user.uid });
      planId = reference.id;
    }
    const previousAssignments = assignments.filter(item => item.planId === planId);
    for (const region of selectedRegions) {
      await setDoc(doc(db, "ppvgAssignments", assignmentId(planId, region)), {
        planId, region, regionName: REGIONS[region], module, targetedToSpecificPeople: targetUserIds.length > 0, targetUserIds: targetUserIds.filter(uid => regionalUsers.find(person => person.id === uid)?.region === region), targetUserNames: targetUserIds.map(uid => regionalUsers.find(person => person.id === uid)?.displayName || regionalUsers.find(person => person.id === uid)?.name || "").filter(Boolean), goal: data.quantity, activity: data.activity,
        objective: data.objective, updatedAt: serverTimestamp(), updatedBy: user.uid
      }, { merge: true });
    }
    for (const previous of previousAssignments) {
      if (!selectedRegions.includes(previous.region)) await deleteDoc(doc(db, "ppvgAssignments", previous.id));
    }
    $("planModal").classList.add("hide"); showToast(id ? "Tarea actualizada y sincronizando" : "Tarea creada y asignada");
  } catch (error) {
    console.error(error); $("planMsg").textContent = error.message || "No se pudo guardar. Revise los permisos de Firestore.";
  } finally {
    button.disabled = false;
    button.innerHTML = originalHTML;
  }
});

function stopRealtimeSync() { realtimeUnsubscribers.forEach(unsubscribe => { try { unsubscribe(); } catch {} }); realtimeUnsubscribers = []; }
function startRealtimeSync() {
  stopRealtimeSync();
  if (!db || !user || !profile) return;
  const assignmentsRef = profile.role === "admin" ? collection(db, "ppvgAssignments") : query(collection(db, "ppvgAssignments"), where("region", "==", profile.region));
  const trackingRef = profile.role === "admin" ? collection(db, "ppvgTracking") : query(collection(db, "ppvgTracking"), where("region", "==", profile.region));
  let plansReady = false, assignmentsReady = false, trackingReady = false;
  const refresh = () => {
    if (!plansReady || !assignmentsReady || !trackingReady) return;
    updateSyncStatus("live");
    const progressById = new Map(realtimeProgress.map(row => [row.id, row]));
    tracking = assignments.map(assignment => ({ ...assignment, ...(progressById.get(assignment.id) || { periodOne: 0, periodTwo: 0, notes: "" }) }));
    renderTrackingModuleFilter();
    renderPlans(); renderTracking();
    if (profile.role === "admin") {
      renderAdminPanel();
      if (editingOwnerId === null) renderAdminOwnersManager();
    }
  };
  realtimeUnsubscribers.push(onSnapshot(doc(db, "ppvgSettings", "formFields"), snap => {
    if (snap.exists() && Array.isArray(snap.data().fields)) {
      formFieldsConfig = sanitizeFieldsList(snap.data().fields);
      localStorage.setItem("ppvg_form_fields_config", JSON.stringify(formFieldsConfig));
      if (editingFieldKey === null) renderAdminFieldsManager();
      if ($("planModal")?.classList.contains("hide")) renderDynamicPlanFormFields();
      renderPlans();
    }
  }, () => {}));
  realtimeUnsubscribers.push(onSnapshot(doc(db, "ppvgSettings", "owners"), snap => {
    if (snap.exists() && Array.isArray(snap.data().owners)) {
      ownersConfig = sanitizeOwnersList(snap.data().owners);
      localStorage.setItem("ppvg_owners_config", JSON.stringify(ownersConfig));
      if (editingOwnerId === null) renderAdminOwnersManager();
      if ($("planModal")?.classList.contains("hide")) renderPlanOwnerSelect();
      renderTrackingModuleFilter();
    }
  }, () => {}));
  realtimeUnsubscribers.push(onSnapshot(collection(db, "ppvgPlans"), snapshot => {
    plans = snapshot.docs.map(item => ({ id: item.id, ...item.data() })); plansReady = true; refresh();
  }, error => { console.error("Realtime ppvgPlans", error); updateSyncStatus("error", "No se pudo sincronizar la planificación."); showToast("No se pudo sincronizar la planificación."); }));
  realtimeUnsubscribers.push(onSnapshot(assignmentsRef, snapshot => {
    assignments = snapshot.docs.map(item => ({ id: item.id, ...item.data() })); assignmentsReady = true; refresh();
  }, error => { console.error("Realtime ppvgAssignments", error); updateSyncStatus("error", "No se pudieron sincronizar las asignaciones."); showToast("No se pudieron sincronizar las asignaciones."); }));
  realtimeUnsubscribers.push(onSnapshot(trackingRef, snapshot => {
    realtimeProgress = snapshot.docs.map(item => ({ id: item.id, ...item.data() })); trackingReady = true; refresh();
  }, error => { console.error("Realtime ppvgTracking", error); updateSyncStatus("error", "No se pudieron sincronizar los avances."); showToast("No se pudieron sincronizar los avances."); }));
}

function getAdminTaskStatus(item) {
  const goal = Number(item.goal || 0);
  const completedAmount = Number(item.periodOne || 0) + Number(item.periodTwo || 0);
  if (goal > 0 && completedAmount >= goal) return "completed";
  if (completedAmount <= 0) return "pending";
  return "inProgress";
}

function renderAdminPanel() {
  if (profile?.role !== "admin") return;
  const progressById = new Map(realtimeProgress.map(row => [row.id, row]));
  const rows = assignments.map(assignment => ({
    ...assignment,
    ...(progressById.get(assignment.id) || { periodOne: 0, periodTwo: 0, notes: "" })
  }));
  const counts = rows.reduce((result, item) => {
    result[getAdminTaskStatus(item)] += 1;
    result.goal += Number(item.goal || 0);
    result.achieved += Number(item.periodOne || 0) + Number(item.periodTwo || 0);
    return result;
  }, { pending: 0, inProgress: 0, completed: 0, goal: 0, achieved: 0 });

  $("adminPlanCount").textContent = plans.length;
  $("adminAssignmentCount").textContent = assignments.length;
  $("adminPendingCount").textContent = counts.pending;
  $("adminInProgressCount").textContent = counts.inProgress;
  $("adminCompletedCount").textContent = counts.completed;
  $("adminProgressCount").textContent = realtimeProgress.length;
  const overallRate = percentage(counts.achieved, counts.goal);
  if ($("adminTotalGoal")) $("adminTotalGoal").textContent = counts.goal.toLocaleString("es-CR");
  if ($("adminTotalAchievedCaption")) {
    $("adminTotalAchievedCaption").textContent = `${counts.achieved.toLocaleString("es-CR")} de ${counts.goal.toLocaleString("es-CR")} ${counts.goal === 1 ? "actividad" : "actividades"} (${overallRate}%)`;
  }
  $("adminOverallProgress").textContent = overallRate + "%";

  $("adminRegionOverview").innerHTML = Object.entries(REGIONS).map(([key, label]) => {
    const regionalRows = rows.filter(row => row.region === key);
    const regionalCounts = regionalRows.reduce((result, item) => {
      result[getAdminTaskStatus(item)] += 1;
      result.goal += Number(item.goal || 0);
      result.achieved += Number(item.periodOne || 0) + Number(item.periodTwo || 0);
      return result;
    }, { pending: 0, inProgress: 0, completed: 0, goal: 0, achieved: 0 });
    const rate = percentage(regionalCounts.achieved, regionalCounts.goal);
    return `<article class="admin-region-row">
      <div class="admin-region-mark">${escapeHTML(label.slice(0,1))}</div>
      <div class="admin-region-info">
        <b>${escapeHTML(label)}</b>
        <small>${regionalRows.length} asignadas · ${regionalCounts.completed} finalizadas · ${regionalCounts.pending} pendientes · ${regionalCounts.inProgress} en proceso</small>
        <div class="admin-region-track"><i style="width:${Math.min(rate,100)}%"></i></div>
      </div>
      <strong>${rate}%</strong>
    </article>`;
  }).join("");
}

function downloadBlob(content, filename, type) {
  const blob = new Blob([content], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

function exportAdminCsv() {
  if (profile?.role !== "admin") return;
  const columns = ["Tarea", "Encargado", "Direccion Regional", "Meta", "Periodo I", "Periodo II", "Avance anual", "Observaciones", "Responsables", "Periodo ejecucion"];
  const rows = tracking.map(row => [
    row.activity,
    row.module,
    REGIONS[row.region] || row.region,
    row.goal,
    row.periodOne || 0,
    row.periodTwo || 0,
    Number(row.periodOne || 0) + Number(row.periodTwo || 0),
    row.notes,
    row.responsible,
    row.period
  ]);
  const csv = [columns, ...rows].map(row => row.map(value => `"${String(value ?? "").replace(/"/g, '""')}"`).join(";")).join("\n");
  downloadBlob("\uFEFF" + csv, `PPVG_reporte_${new Date().toISOString().slice(0, 10)}.csv`, "text/csv;charset=utf-8");
  showToast("Reporte CSV descargado.");
}

function exportAdminJson() {
  if (profile?.role !== "admin") return;
  const backup = { exportedAt: new Date().toISOString(), exportedBy: user.uid, plans, assignments, tracking, regionalUsers, formFieldsConfig, ownersConfig };
  downloadBlob(JSON.stringify(backup, null, 2), `PPVG_respaldo_${new Date().toISOString().slice(0, 10)}.json`, "application/json");
  showToast("Respaldo JSON descargado.");
}

async function loadTracking() {
  const snapshot = profile.role === "admin"
    ? await getDocs(collection(db, "ppvgAssignments"))
    : await getDocs(query(collection(db, "ppvgAssignments"), where("region", "==", profile.region)));
  const rows = await Promise.all(snapshot.docs.map(async assignmentDoc => {
    const assignment = { id: assignmentDoc.id, ...assignmentDoc.data() };
    const progressSnapshot = await getDoc(doc(db, "ppvgTracking", assignment.id));
    return { ...assignment, ...(progressSnapshot.exists() ? progressSnapshot.data() : { periodOne: 0, periodTwo: 0, notes: "" }) };
  }));
  tracking = rows;
  renderTrackingModuleFilter();
  renderTracking();
}

$("regionFilter").addEventListener("change", renderTracking);
$("moduleFilter").addEventListener("change", renderTracking);
$("trackingSearch")?.addEventListener("input", renderTracking);
function percentage(value, goal) { return goal > 0 ? Math.round(value / goal * 100) : 0; }
function renderTracking() {
  const selectedRegion = $("regionFilter").value;
  const selectedModule = $("moduleFilter").value;
  let rows = tracking.filter(item => profile.role !== "admin" ? (item.region === profile.region && (!item.targetedToSpecificPeople || (item.targetUserIds || []).includes(user.uid))) : (selectedRegion === "all" || item.region === selectedRegion));
  if (selectedModule !== "all") rows = rows.filter(item => (item.module || "") === selectedModule);
  const search = ($("trackingSearch")?.value || "").toLowerCase().trim();
  if (search) rows = rows.filter(item => [item.activity, item.objective, item.module, item.regionName, REGIONS[item.region]].some(value => String(value || "").toLowerCase().includes(search)));
  const totals = rows.reduce((sum, item) => {
    sum.goal += Number(item.goal || 0); sum.one += Number(item.periodOne || 0); sum.two += Number(item.periodTwo || 0); return sum;
  }, { goal: 0, one: 0, two: 0 });
  $("assignedCount").textContent = rows.length;
  $("firstProgress").textContent = percentage(totals.one, totals.goal) + "%";
  $("secondProgress").textContent = percentage(totals.two, totals.goal) + "%";
  $("annualProgress").textContent = percentage(totals.one + totals.two, totals.goal) + "%";
  if ($("trackingCount")) $("trackingCount").textContent = `${rows.length} ${rows.length === 1 ? "actividad" : "actividades"}`;
  const renderTrackingCard = item => {
    const one = Number(item.periodOne || 0), two = Number(item.periodTwo || 0), goal = Number(item.goal || 0), annual = one + two;
    const canEdit = profile.role === "admin" || item.region === profile.region;
    const p1 = percentage(one, goal), p2 = percentage(two, goal), pa = percentage(annual, goal);
    return `<article class="tracking-card">
      <div class="tracking-card-top">
        <div><span class="eyebrow">${escapeHTML(REGIONS[item.region] || item.region)} · ${escapeHTML(item.module || "PPVG")} · META ${goal}</span>
          <h3>${escapeHTML(item.activity || "Actividad sin título")}</h3>
          <p class="tracking-objective">${escapeHTML(item.objective || "Sin objetivo específico registrado.")}</p>
          <div class="tracking-meta"><span class="tag tag-blue">${goal} actividades previstas</span><span class="tag ${pa >= 100 ? "tag-green" : "tag-muted"}">${pa}% de avance anual</span></div>
        </div>
        <div class="tracking-card-actions">${canEdit ? `<button class="action" type="button" data-progress="${escapeHTML(item.id)}">${profile.role === "admin" ? "Consultar avance" : "Registrar avance"}</button>` : ""}</div>
      </div>
      <div class="progress-grid">
        <div class="progress-metric"><div class="progress-metric-head"><span>I PERÍODO</span><b>${p1}%</b></div><div class="progress-track"><div class="progress-fill" style="width:${Math.min(p1,100)}%"></div></div><div class="progress-foot">${one} de ${goal} actividades</div></div>
        <div class="progress-metric"><div class="progress-metric-head"><span>II PERÍODO</span><b>${p2}%</b></div><div class="progress-track"><div class="progress-fill" style="width:${Math.min(p2,100)}%"></div></div><div class="progress-foot">${two} de ${goal} actividades</div></div>
        <div class="progress-metric annual"><div class="progress-metric-head"><span>RESULTADO ANUAL</span><b>${pa}%</b></div><div class="progress-track"><div class="progress-fill" style="width:${Math.min(pa,100)}%"></div></div><div class="progress-foot">${annual} de ${goal} actividades acumuladas</div></div>
      </div>
      <div class="tracking-card-bottom"><small><b>Observaciones:</b> ${escapeHTML(item.notes || "Sin observaciones registradas.")}</small><small>Actualizado por la Dirección Regional correspondiente</small></div>
    </article>`;
  };
  if (!rows.length) {
    $("trackingBody").innerHTML = '<div class="empty-state"><strong>No hay actividades para mostrar</strong><p>Las tareas asignadas aparecerán aquí. Puede cambiar los filtros o consultar con Administración si esperaba ver alguna actividad.</p></div>';
  } else if (profile.role === "admin" && selectedRegion === "all") {
    const grouped = Object.keys(REGIONS).map(regionKey => ({ regionKey, items: rows.filter(item => item.region === regionKey) })).filter(group => group.items.length);
    $("trackingBody").innerHTML = grouped.map(group => `<section class="tracking-region-group"><div class="tracking-region-heading"><div><small>DIRECCIÓN REGIONAL</small><h2>${escapeHTML(REGIONS[group.regionKey])}</h2></div><span>${group.items.length} ${group.items.length === 1 ? "actividad" : "actividades"}</span></div>${group.items.map(renderTrackingCard).join("")}</section>`).join("");
  } else {
    $("trackingBody").innerHTML = rows.map(renderTrackingCard).join("");
  }
  document.querySelectorAll("[data-progress]").forEach(button => button.addEventListener("click", () => editProgress(button.dataset.progress)));
}

function editProgress(id) {
  const item = tracking.find(row => row.id === id); if (!item) return;
  const plan = plans.find(row => row.id === item.planId) || {};
  const value = (key, fallback = "—") => {
    const result = plan[key] ?? item[key];
    return result === undefined || result === null || result === "" ? fallback : result;
  };
  const activeDynamicFields = formFieldsConfig
    .filter(f => f.enabled || (plan[f.key] !== undefined && plan[f.key] !== ""))
    .map(f => [f.label, value(f.key)]);

  const detailFields = [
    ["Encargado", value("module", ownersConfig[0]?.name || "PPVG")],
    ...activeDynamicFields,
    ["Dirección Regional asignada", REGIONS[item.region] || item.region || "—"]
  ];
  $("progressId").value = id;
  $("progressActivity").textContent = `${item.activity || "Actividad"} · ${REGIONS[item.region] || item.region || "Dirección Regional"}`;
  $("progressTaskDetails").innerHTML = `<div class="progress-details-heading"><div><span>INFORMACIÓN DE LA TAREA</span><h3>Detalle del planeamiento asignado</h3></div><span class="progress-details-badge">PPVG · 2027</span></div><div class="progress-details-grid">${detailFields.map(([label, content]) => `<div class="progress-detail-item"><small>${escapeHTML(label)}</small><p>${escapeHTML(content)}</p></div>`).join("")}</div>`;
  $("progressGoal").value = item.goal ?? plan.quantity ?? plan.goal ?? 0;
  $("progressOne").value = item.periodOne || 0; $("progressTwo").value = item.periodTwo || 0;
  $("progressNotes").value = item.notes || ""; $("progressMsg").textContent = "";
  const readOnly = profile.role === "admin";
  ["progressOne", "progressTwo", "progressNotes"].forEach(field => $(field).disabled = readOnly);
  $("progressForm").querySelector("button.primary").classList.toggle("hide", readOnly);
  updatePreview(); $("progressModal").classList.remove("hide");
}
function updatePreview() {
  const goal = Math.max(0, Number($("progressGoal").value) || 0);
  const one = Math.max(0, Number($("progressOne").value) || 0);
  const two = Math.max(0, Number($("progressTwo").value) || 0);
  const total = one + two, remaining = Math.max(0, goal - total);
  const p1 = percentage(one, goal), p2 = percentage(two, goal), pa = percentage(total, goal);
  $("calcPreview").textContent = `I período: ${p1}% · II período: ${p2}% · Anual: ${pa}%`;
  if ($("progressEntered")) $("progressEntered").textContent = `${total} / ${goal}`;
  if ($("progressRemaining")) $("progressRemaining").textContent = remaining;
  if ($("progressEntryFill")) $("progressEntryFill").style.width = `${Math.min(pa,100)}%`;
  [["progressOnePercent",p1],["progressTwoPercent",p2],["progressAnnualPercent",pa]].forEach(([id,val])=>{if($(id))$(id).textContent=`${val}%`;});
  [["progressOneFill",p1],["progressTwoFill",p2],["progressAnnualFill",pa]].forEach(([id,val])=>{if($(id))$(id).style.width=`${Math.min(val,100)}%`;});
  const over = total > goal;
  if ($("progressLimitHint")) {
    $("progressLimitHint").textContent = over ? `Se excede la meta por ${total-goal}. Ajuste los valores para poder guardar.` : `Puede registrar ${remaining} actividad${remaining===1?"":"es"} más entre ambos períodos. El total no puede superar la meta.`;
    $("progressLimitHint").classList.toggle("over-limit",over);
  }
  $("progressOne").max = String(Math.max(0,goal-two));
  $("progressTwo").max = String(Math.max(0,goal-one));
  const save = $("progressForm").querySelector("button.primary");
  if(save && profile.role === "regional") save.disabled = over;
}
["progressOne", "progressTwo"].forEach(id => {
  const field = $(id);
  field.addEventListener("beforeinput", event => {
    if (event.inputType.startsWith("insert") && event.data !== null && /\D/.test(event.data)) {
      event.preventDefault();
    }
  });
  field.addEventListener("input", () => {
    const cleanValue = field.value.replace(/\D/g, "");
    if (field.value !== cleanValue) field.value = cleanValue;
    updatePreview();
  });
});
$("progressForm").addEventListener("submit", async event => {
  event.preventDefault();
  const id = $("progressId").value, item = tracking.find(row => row.id === id); if (!item || profile.role !== "regional") return;
  const oneText = $("progressOne").value, twoText = $("progressTwo").value;
  if (!/^\d+$/.test(oneText) || !/^\d+$/.test(twoText)) {
    $("progressMsg").textContent = "Ingrese únicamente números enteros, sin letras, espacios ni símbolos.";
    return;
  }
  const one = Number(oneText), two = Number(twoText);
  if (!Number.isSafeInteger(one) || !Number.isSafeInteger(two)) { $("progressMsg").textContent = "Ingrese una cantidad numérica válida."; return; }
  if (one + two > Number(item.goal || 0)) { $("progressMsg").textContent = "La suma de los logros no puede superar la meta asignada."; return; }
  const data = { assignmentId: id, planId: item.planId, region: item.region, goal: Number(item.goal || 0), activity: item.activity, objective: item.objective || "", periodOne: one, periodTwo: two, notes: $("progressNotes").value.trim(), updatedAt: serverTimestamp(), updatedBy: user.uid };
  try {
    await setDoc(doc(db, "ppvgTracking", id), data, { merge: true });
    $("progressModal").classList.add("hide"); showToast("Seguimiento actualizado correctamente");
  } catch (error) { console.error(error); $("progressMsg").textContent = "No se pudo guardar. Verifique las reglas de Firestore."; }
});

// ═══════════════════════════════════════════════════════════════
// INTERACTIVIDAD VISUAL DEL FORMULARIO PPVG (#planModal)
// ═══════════════════════════════════════════════════════════════
function updatePlanFormVisualProgress() {
  const modal = $("planModal");
  if (!modal || modal.classList.contains("hide")) return;

  const ownerOk = Boolean($("planModule")?.value?.trim());
  const dynInputs = [...document.querySelectorAll("#planForm [data-field-key]")];
  const filledDyn = dynInputs.filter(el => String(el.value || "").trim().length > 0).length;
  const selectedRegions = [...document.querySelectorAll("#assignmentBuilder input:checked")];
  const regionsOk = selectedRegions.length > 0;

  const s1 = $("statusSection01");
  if (s1) {
    s1.textContent = ownerOk ? "Listo" : "Pendiente";
    s1.classList.toggle("is-ready", ownerOk);
  }

  const s2 = $("statusSection02");
  const stratInputs = [...document.querySelectorAll("#dynamicStrategicGrid [data-field-key]")];
  const stratFilled = stratInputs.filter(el => String(el.value || "").trim().length > 0).length;
  if (s2) {
    s2.textContent = stratInputs.length ? `${stratFilled}/${stratInputs.length} campos` : "Listo";
    s2.classList.toggle("is-ready", stratInputs.length > 0 && stratFilled === stratInputs.length);
  }

  const s3 = $("statusSection03");
  const progInputs = [...document.querySelectorAll("#dynamicProgrammingGrid [data-field-key]")];
  const progFilled = progInputs.filter(el => String(el.value || "").trim().length > 0).length;
  if (s3) {
    s3.textContent = progInputs.length ? `${progFilled}/${progInputs.length} campos` : "Listo";
    s3.classList.toggle("is-ready", progInputs.length > 0 && progFilled === progInputs.length);
  }

  const s4 = $("statusSection04");
  if (s4) {
    s4.textContent = `${selectedRegions.length} ${selectedRegions.length === 1 ? "región" : "regiones"}`;
    s4.classList.toggle("is-ready", regionsOk);
  }

  const completedSections = [
    ownerOk,
    stratInputs.length === 0 || stratFilled > 0,
    progInputs.length === 0 || progFilled > 0,
    regionsOk
  ].filter(Boolean).length;

  const badge = $("planCompletionBadge");
  if (badge) {
    badge.textContent = `${completedSections}/4 secciones · ${filledDyn}/${dynInputs.length} campos`;
  }
}

document.querySelectorAll("[data-jump-section]").forEach(btn => {
  btn.addEventListener("click", () => {
    const targetId = btn.dataset.jumpSection;
    const targetEl = $(targetId);
    document.querySelectorAll(".plan-stepper .step-pill").forEach(pill => {
      pill.classList.toggle("active", pill === btn);
    });
    if (targetEl && !targetEl.classList.contains("hide")) {
      targetEl.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
  });
});

$("selectAllRegionsBtn")?.addEventListener("click", () => {
  document.querySelectorAll("#assignmentBuilder input[type='checkbox']").forEach(cb => { cb.checked = true; });
  $("assignmentBuilder")?.dispatchEvent(new Event("change"));
  updatePlanFormVisualProgress();
});

$("clearRegionsBtn")?.addEventListener("click", () => {
  document.querySelectorAll("#assignmentBuilder input[type='checkbox']").forEach(cb => { cb.checked = false; });
  $("assignmentBuilder")?.dispatchEvent(new Event("change"));
  updatePlanFormVisualProgress();
});

$("planForm")?.addEventListener("input", updatePlanFormVisualProgress);
$("planForm")?.addEventListener("change", updatePlanFormVisualProgress);
