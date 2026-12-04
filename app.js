(() => {
  "use strict";

  // Mobile navigation toggle
  const navToggle = document.getElementById("navToggle");
  const navLinks = document.getElementById("navLinks");
  if (navToggle && navLinks) {
    navToggle.addEventListener("click", () => {
      const open = navLinks.classList.toggle("open");
      navToggle.setAttribute("aria-expanded", String(open));
    });
    navLinks.querySelectorAll("a").forEach((link) => {
      link.addEventListener("click", () => {
        navLinks.classList.remove("open");
        navToggle.setAttribute("aria-expanded", "false");
      });
    });
  }

  // Layer tabs
  const tabBtns = document.querySelectorAll(".tab-btn[data-tab]");
  const tabPanels = document.querySelectorAll(".tab-panel");
  tabBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      const target = btn.dataset.tab;
      tabBtns.forEach((b) => {
        b.classList.toggle("active", b === btn);
        b.setAttribute("aria-selected", String(b === btn));
      });
      tabPanels.forEach((panel) => {
        panel.classList.toggle("active", panel.id === target);
      });
    });
  });

  // PostgreSQL RBAC & RLS Workbench
  const roleData = {
    clinician: {
      title: "clinician_role (Doctors, Nurses, Care Staff — via Local Web UI)",
      perms: [
        ["patient_demographics", "SELECT (Assigned Patients)"],
        ["clinical_notes", "SELECT, INSERT (Own Notes)"],
        ["billing_ledgers", "DENIED"],
        ["ddl_schema_admin", "DENIED"],
        ["pgaudit_logs", "DENIED (Read-Only Block)"],
      ],
      sql: `-- Staff log into our Local Clinic Web UI; PostgreSQL enforces roles behind the scenes
CREATE ROLE clinician_role NOLOGIN;
GRANT USAGE ON SCHEMA clinic TO clinician_role;
GRANT SELECT ON clinic.patient_demographics TO clinician_role;
GRANT SELECT, INSERT ON clinic.clinical_notes TO clinician_role;
REVOKE ALL ON clinic.billing_ledgers FROM clinician_role;

ALTER TABLE clinic.patient_demographics ENABLE ROW LEVEL SECURITY;
CREATE POLICY clinician_assigned_patients
  ON clinic.patient_demographics
  FOR SELECT TO clinician_role
  USING (assigned_provider_id = current_setting('app.user_id')::uuid);`,
    },
    front_desk: {
      title: "front_desk_role (Intake & Scheduling Staff — via Local Web UI)",
      perms: [
        ["patient_demographics", "SELECT, INSERT, UPDATE"],
        ["clinical_notes", "DENIED (Minimum Necessary)"],
        ["billing_ledgers", "SELECT, INSERT (Co-pay Only)"],
        ["ddl_schema_admin", "DENIED"],
        ["pgaudit_logs", "DENIED"],
      ],
      sql: `-- Front-desk intake form blocks clinical notes and diagnoses
CREATE ROLE front_desk_role NOLOGIN;
GRANT USAGE ON SCHEMA clinic TO front_desk_role;
GRANT SELECT, INSERT, UPDATE (full_name, dob, phone, emergency_contact)
  ON clinic.patient_demographics TO front_desk_role;
GRANT SELECT, INSERT ON clinic.appointments TO front_desk_role;
REVOKE ALL ON clinic.clinical_notes FROM front_desk_role;`,
    },
    clinic_admin: {
      title: "clinic_dba_admin (Designated Technical Steward — Named Login Only)",
      perms: [
        ["patient_demographics", "NO DIRECT PHI VIEW (Metadata Only)"],
        ["clinical_notes", "DENIED (Separation of Duties)"],
        ["billing_ledgers", "SCHEMA ADMIN ONLY"],
        ["ddl_schema_admin", "ALLOWED (TLS 1.3 + MFA Required)"],
        ["pgaudit_logs", "APPEND-ONLY STREAM TO B2"],
      ],
      sql: `-- Enforce TLS 1.3 and pgaudit (PostgreSQL Audit Extension) in postgresql.conf
ssl = on
ssl_min_protocol_version = 'TLSv1.3'
shared_preload_libraries = 'pgaudit'
pgaudit.log = 'write, ddl, role'
log_connections = on
log_disconnections = on
-- Named admin accounts inherit clinic_dba_admin; shared logins are banned
CREATE USER e_sifat_admin WITH PASSWORD '...' IN ROLE clinic_dba_admin;`,
    },
    audit_viewer: {
      title: "compliance_auditor (Office Manager — 15-Minute Friday Check)",
      perms: [
        ["patient_demographics", "DENIED"],
        ["clinical_notes", "DENIED"],
        ["billing_ledgers", "DENIED"],
        ["ddl_schema_admin", "DENIED"],
        ["pgaudit_logs", "SELECT (Read-Only Integrity Review)"],
      ],
      sql: `-- Read-only audit role for the Friday maintenance check
CREATE ROLE compliance_auditor NOLOGIN;
GRANT USAGE ON SCHEMA audit TO compliance_auditor;
GRANT SELECT ON audit.access_events_summary TO compliance_auditor;
-- Stops any user from changing or erasing past audit entries
REVOKE UPDATE, DELETE, TRUNCATE ON ALL TABLES IN SCHEMA audit FROM PUBLIC;`,
    },
  };

  const roleChips = document.querySelectorAll(".role-chip");
  const permTitle = document.getElementById("rbacRoleTitle");
  const permMatrix = document.getElementById("rbacPermMatrix");
  const sqlCode = document.getElementById("rbacSqlCode");

  function renderRole(roleKey) {
    const info = roleData[roleKey];
    if (!info || !permTitle || !permMatrix || !sqlCode) return;
    permTitle.textContent = info.title;
    permMatrix.innerHTML = info.perms
      .map(([obj, status]) => {
        const isDeny = status.startsWith("DENIED") || status.startsWith("NO DIRECT");
        return `<div class="perm-row">
          <code>${obj}</code>
          <span class="${isDeny ? "perm-deny" : "perm-allow"}">${status}</span>
        </div>`;
      })
      .join("");
    sqlCode.textContent = info.sql;
  }

  roleChips.forEach((chip) => {
    chip.addEventListener("click", () => {
      roleChips.forEach((c) => c.classList.remove("active"));
      chip.classList.add("active");
      renderRole(chip.dataset.role);
    });
  });
  renderRole("clinician");

  // Interactive Clinic Cost Calculator ($0.00695/GB/mo Backblaze B2 with BAA)
  const staffRange = document.getElementById("staffCount");
  const storageRange = document.getElementById("storageGb");
  const staffVal = document.getElementById("staffCountVal");
  const storageVal = document.getElementById("storageGbVal");
  const b2CostEl = document.getElementById("b2Cost");
  const pwCostEl = document.getElementById("pwCost");
  const totalCostEl = document.getElementById("totalMonthlyCost");
  const baaNoteEl = document.getElementById("baaNote");
  const useBitwardenEl = document.getElementById("includeBitwarden");

  function updateCostCalc() {
    if (!staffRange || !storageRange) return;
    const staff = Number(staffRange.value);
    const gb = Number(storageRange.value);
    const includePwMgr = useBitwardenEl ? useBitwardenEl.checked : false;

    staffVal.textContent = `${staff} staff`;
    storageVal.textContent = `${gb} GB`;

    // Paid Backblaze B2 business account (eligible for HIPAA BAA): $0.00695/GB/mo ($6.95/TB/mo)
    const b2Monthly = Math.round(gb * 0.695 + 1e-9) / 100;
    const pwMonthly = includePwMgr ? staff * 4 : 0;
    const total = b2Monthly + pwMonthly;

    b2CostEl.textContent = `$${b2Monthly.toFixed(2)} / mo`;
    if (pwCostEl) pwCostEl.textContent = `$${pwMonthly.toFixed(2)} / mo`;
    totalCostEl.textContent = `$${total.toFixed(2)} / mo`;
    if (baaNoteEl) {
      const altFree = Math.round(Math.max(0, gb - 10) * 0.695 + 1e-9) / 100;
      baaNoteEl.textContent = includePwMgr
        ? `Includes $${b2Monthly.toFixed(2)} Backblaze B2 (BAA-eligible) + $${pwMonthly.toFixed(2)} Bitwarden (${staff} × $4)`
        : `Scales under $15/mo up to 2 TB with KeePassXC (~$${altFree.toFixed(2)}/mo if 10 GB free applies)`;
    }
  }

  [staffRange, storageRange, useBitwardenEl].forEach((el) => {
    if (el) el.addEventListener("input", updateCostCalc);
    if (el) el.addEventListener("change", updateCostCalc);
  });
  updateCostCalc();

  // Interactive 15-Minute Weekly Runbook Checklist
  const STORAGE_KEY = "clinic_weekly_runbook_v2";
  const checkBoxes = document.querySelectorAll(".runbook-check");
  const progressFill = document.getElementById("runbookProgress");
  const progressText = document.getElementById("runbookStatus");
  const resetRunbookBtn = document.getElementById("resetRunbookBtn");
  const printRunbookBtn = document.getElementById("printRunbookBtn");

  function loadRunbookState() {
    try {
      return JSON.parse(localStorage.getItem(STORAGE_KEY) || "{}");
    } catch {
      return {};
    }
  }

  function saveRunbookState(state) {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch {
      // Ignore storage errors in restricted browsers
    }
  }

  function refreshRunbookUI() {
    const total = checkBoxes.length;
    let doneCount = 0;
    let minsDone = 0;
    const state = {};

    checkBoxes.forEach((cb) => {
      const row = cb.closest(".check-item");
      state[cb.id] = cb.checked;
      if (cb.checked) {
        doneCount += 1;
        minsDone += Number(cb.dataset.mins || 3);
        if (row) row.classList.add("done");
      } else if (row) {
        row.classList.remove("done");
      }
    });

    const pct = total ? Math.round((doneCount / total) * 100) : 0;
    if (progressFill) progressFill.style.width = `${pct}%`;
    if (progressText) {
      progressText.textContent = `${doneCount} of ${total} tasks completed (${minsDone} / 15 min) — ${pct}%`;
    }
    saveRunbookState(state);
  }

  const saved = loadRunbookState();
  checkBoxes.forEach((cb) => {
    if (saved[cb.id]) cb.checked = true;
    cb.addEventListener("change", refreshRunbookUI);
  });
  refreshRunbookUI();

  if (resetRunbookBtn) {
    resetRunbookBtn.addEventListener("click", () => {
      checkBoxes.forEach((cb) => {
        cb.checked = false;
      });
      refreshRunbookUI();
    });
  }

  if (printRunbookBtn) {
    printRunbookBtn.addEventListener("click", () => {
      window.print();
    });
  }

  // Interactive Phishing Red-Flag Spotter
  const clueBtns = document.querySelectorAll(".clue-btn");
  const clueFeedback = document.getElementById("clueFeedback");
  const clueCountEl = document.getElementById("clueCount");
  const foundSet = new Set();

  clueBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.dataset.clue;
      btn.classList.add("found");
      foundSet.add(id);
      if (clueCountEl) {
        clueCountEl.textContent = `${foundSet.size} / ${clueBtns.length} red flags spotted`;
      }
      if (clueFeedback) {
        clueFeedback.innerHTML = `<strong>Red Flag Detected:</strong> ${btn.dataset.reason}`;
      }
    });
  });

  // HHS SRA Tool Walkthrough Stepper
  const sraSteps = [
    {
      title: "Step 1: Clinic Profile & Device List",
      detail:
        "Open the free HHS/ONC Security Risk Assessment (SRA) Tool v3.6 on Windows and list your clinic PCs, PostgreSQL host, local clinic web interface, and Backblaze B2 storage.",
    },
    {
      title: "Step 2: HIPAA Security Rule Questions",
      detail:
        "Answer the Administrative, Physical, and Technical questions mapped to NIST SP 800-66r2, checking off BitLocker disk locks, RBAC logins, and weekly restore logs.",
    },
    {
      title: "Step 3: Risk Rating (Low, Moderate, High)",
      detail:
        "Score any remaining gaps using the v3.6 NIST-aligned scale and attach notes from your 15-minute Friday runbook binder.",
    },
    {
      title: "Step 4: Section Approval & Audit PDF",
      detail:
        "Use the v3.6 'Reviewed-By' button to save reviewer names and dates, then export a timestamped PDF report for your clinic records.",
    },
  ];

  const sraBtns = document.querySelectorAll(".sra-step-btn");
  const sraTitle = document.getElementById("sraStepTitle");
  const sraDesc = document.getElementById("sraStepDesc");

  sraBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      const idx = Number(btn.dataset.step);
      sraBtns.forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      if (sraSteps[idx] && sraTitle && sraDesc) {
        sraTitle.textContent = sraSteps[idx].title;
        sraDesc.textContent = sraSteps[idx].detail;
      }
    });
  });
})();
