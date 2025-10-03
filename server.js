// ====================== SERVER.JS ======================
// SMART PROPERTY Management Backend
// -------------------------------------------------------
// Features:
// - Login (admin / tenant)
// - Signup (tenant)
// - Tenant info retrieval
// - Rent payment processing
// - Admin: view tenants, notifications, clear notifications
// - Houses (dummy data)
// - Auto notifications (lease expiring, overdue rent)
// - Backwards-compatible API routes expected by frontends
// -------------------------------------------------------

const express = require("express");
const fs = require("fs");
const path = require("path");

const app = express();
const PORT = 3000;
const DATA_FILE = path.join(__dirname, "data.json");

app.use(express.json());
app.use(express.static(path.join(__dirname))); // Serve HTML/JS/CSS files

// ---------------------- HELPERS ------------------------
function readRawData() {
  if (!fs.existsSync(DATA_FILE)) {
    return { tenants: {}, admins: {}, notifications: [] };
  }
  try {
    return JSON.parse(fs.readFileSync(DATA_FILE, "utf-8"));
  } catch (e) {
    console.error("Failed to parse data.json:", e);
    return { tenants: {}, admins: {}, notifications: [] };
  }
}

function loadDataAndEnsure() {
  let data = readRawData();

  if (!data.tenants) data.tenants = {};
  if (!data.admins) data.admins = {};
  if (!data.notifications) data.notifications = [];

  // Run auto checks and persist if changed
  const changed = checkAutoNotifications(data);
  if (changed) saveData(data);

  return data;
}

function saveData(data) {
  fs.writeFileSync(DATA_FILE, JSON.stringify(data, null, 2));
}

// ---------------------- AUTO NOTIFICATIONS -------------
// Returns true if data.notifications was changed (so caller can persist)
function checkAutoNotifications(data) {
  const now = new Date();
  let changed = false;

  Object.entries(data.tenants || {}).forEach(([id, tenant]) => {
    // prefer rentEnd, fallback leaseEnd (some earlier code used leaseEnd)
    const endStr = tenant.rentEnd || tenant.leaseEnd;
    if (!endStr) return;

    const leaseDate = new Date(endStr);
    if (isNaN(leaseDate.getTime())) return; // invalid date, skip

    const diffDays = Math.ceil((leaseDate - now) / (1000 * 60 * 60 * 24));

    // Lease expiring soon: within 14 days and not already notified
    if (diffDays > 0 && diffDays <= 14) {
      const msg = `${tenant.name}'s lease will expire in ${diffDays} days.`;
      if (!data.notifications.some(n => n.message === msg)) {
        data.notifications.unshift({
          type: "system",
          date: new Date().toISOString(),
          message: msg
        });
        changed = true;
      }
    }

    // Rent overdue: lease ended and rentDue > 0
    if (leaseDate < now && Number(tenant.rentDue) > 0) {
      const msg = `${tenant.name} has overdue rent of $${tenant.rentDue}.`;
      if (!data.notifications.some(n => n.message === msg)) {
        data.notifications.unshift({
          type: "system",
          date: new Date().toISOString(),
          message: msg
        });
        changed = true;
      }
    }
  });

  return changed;
}

// ---------------------- LOGIN --------------------------
app.post("/login", (req, res) => {
  const { username, password } = req.body;
  const data = loadDataAndEnsure();

  // Admin login
  if (data.admins[username] && data.admins[username].password === password) {
    data.admins[username].lastLogin = new Date().toISOString();
    saveData(data);
    return res.json({ role: "admin", username });
  }

  // Tenant login
  if (data.tenants[username] && data.tenants[username].password === password) {
    data.tenants[username].lastLogin = new Date().toISOString();
    saveData(data);
    return res.json({ role: "tenant", username });
  }

  res.status(401).send("Invalid username or password");
});

// ---------------------- SIGNUP -------------------------
app.post("/signup", (req, res) => {
  const { name, username, password, contact, leaseEnd } = req.body;
  const data = loadDataAndEnsure();

  if (!username || !password || !name) {
    return res.status(400).send("Missing required fields (name, username, password).");
  }

  if (data.tenants[username] || data.admins[username]) {
    return res.status(400).send("Username already exists");
  }

  // Default tenant record
  data.tenants[username] = {
    apartment: req.body.apartment || "",
    contact: contact || "",
    lastLogin: new Date().toISOString(),
    lateFee: 0,
    name,
    password,
    paymentHistory: [],
    profilepic: "default.png",
    rentDue: typeof req.body.rentDue === "number" ? req.body.rentDue : 500,
    rentEnd: leaseEnd || "2025-12-31",
    location: req.body.location || []
  };

  // Run auto notifications (in case new tenant triggers anything)
  checkAutoNotifications(data);
  saveData(data);
  res.json({ username });
});

// ---------------------- TENANT INFO --------------------
app.get("/api/tenant/:id", (req, res) => {
  const data = loadDataAndEnsure();
  const tenant = data.tenants[req.params.id];
  if (!tenant) return res.status(404).send("Tenant not found");
  res.json(tenant);
});

// Provide a files endpoint so admin downloadFiles() does not 404
app.get("/api/tenant/:id/files", (req, res) => {
  // placeholder - return empty list; you can implement real file storage later
  res.json({ files: [] });
});

// ---------------------- PAY RENT -----------------------
// Backwards-compatible endpoint: POST /pay  (body: { tenantId, amount, method })
app.post("/pay", (req, res) => {
  const { tenantId, amount, method } = req.body;
  if (!tenantId || typeof amount !== "number") {
    return res.status(400).send("Missing tenantId or amount (number).");
  }
  return processPaymentAndRespond(tenantId, amount, method || "unknown", res);
});

// Also accept POST /api/pay/:tenantId with JSON body { amount, method }
app.post("/api/pay/:tenantId", (req, res) => {
  const tenantId = req.params.tenantId;
  const { amount, method } = req.body;
  if (typeof amount !== "number") {
    return res.status(400).send("Missing amount (number) in body.");
  }
  return processPaymentAndRespond(tenantId, amount, method || "unknown", res);
});

function processPaymentAndRespond(tenantId, amount, method, res) {
  const data = loadDataAndEnsure();
  const tenant = data.tenants[tenantId];
  if (!tenant) return res.status(404).send("Tenant not found");

  let remaining = amount;
  let rentPaid = 0;
  let latePaid = 0;

  // Pay rent first
  if (tenant.rentDue > 0) {
    rentPaid = Math.min(remaining, tenant.rentDue);
    tenant.rentDue -= rentPaid;
    remaining -= rentPaid;
  }

  // Then late fee
  if (remaining > 0 && tenant.lateFee > 0) {
    latePaid = Math.min(remaining, tenant.lateFee);
    tenant.lateFee -= latePaid;
    remaining -= latePaid;
  }

  // Log payment
  const paymentRecord = {
    id: Date.now().toString(),
    date: new Date().toISOString(),
    amount,
    method,
    appliedTo: {
      rent: rentPaid,
      lateFee: latePaid,
      credit: remaining
    }
  };
  tenant.paymentHistory = tenant.paymentHistory || [];
  tenant.paymentHistory.push(paymentRecord);

  // Notify admin
  data.notifications = data.notifications || [];
  data.notifications.unshift({
    type: "payment",
    message: `${tenant.name} paid $${amount} via ${method}`,
    date: new Date().toISOString()
  });

  // After payment, re-run auto notifications (it may remove/replace nothing but keeps consistency)
  checkAutoNotifications(data);

  saveData(data);
  return res.json({ success: true, payment: paymentRecord });
}

// ---------------------- ADMIN: ALL TENANTS -------------
app.get("/admin/tenants", (req, res) => {
  const data = loadDataAndEnsure();
  res.json(data.tenants);
});

// Backwards-compatible API path used by admin.html
app.get("/api/tenants", (req, res) => {
  const data = loadDataAndEnsure();
  res.json(data.tenants);
});

// ---------------------- ADMIN: NOTIFICATIONS -----------
app.get("/admin/notifications", (req, res) => {
  const data = loadDataAndEnsure();
  res.json(data.notifications || []);
});

// Backwards-compatible API path used by admin.html
app.get("/api/notifications", (req, res) => {
  const data = loadDataAndEnsure();
  res.json(data.notifications || []);
});

// ---------------------- ADMIN: CLEAR NOTIFICATIONS -----
app.post("/admin/notifications/clear", (req, res) => {
  const data = loadDataAndEnsure();
  data.notifications = [];
  saveData(data);
  res.json({ success: true });
});

// Also provide api path to clear
app.post("/api/notifications/clear", (req, res) => {
  const data = loadDataAndEnsure();
  data.notifications = [];
  saveData(data);
  res.json({ success: true });
});

// ---------------------- HOUSES (dummy data) ------------
app.get("/api/houses", (req, res) => {
  const houses = [
    { title: "2BR Apartment", location: "Downtown", price: "$1200/mo" },
    { title: "Studio Flat", location: "Uptown", price: "$800/mo" },
    { title: "3BR Condo", location: "Suburb", price: "$1500/mo" }
  ];
  res.json(houses);
});

// ---------------------- HTML ROUTES --------------------
// Serve login page
app.get("/", (req, res) => {
  res.sendFile(path.join(__dirname, "index.html"));
});

// Serve tenant dashboard (old name)
app.get("/tenant.html", (req, res) => {
  res.sendFile(path.join(__dirname, "tenant.html"));
});

// Serve tenant dashboard (rental.html) for pages which redirect there
app.get("/rental.html", (req, res) => {
  // if rental.html exists, serve it; otherwise fallback to tenant.html
  const rentalPath = path.join(__dirname, "rental.html");
  if (fs.existsSync(rentalPath)) {
    return res.sendFile(rentalPath);
  }
  return res.sendFile(path.join(__dirname, "tenant.html"));
});

// Serve admin dashboard
app.get("/admin.html", (req, res) => {
  res.sendFile(path.join(__dirname, "admin.html"));
});

// ---------------------- TENANT: EXTEND LEASE -----------
app.post("/tenant/extend-lease", (req, res) => {
  const { tenantId, extraMonths } = req.body;
  const data = loadData();
  const tenant = data.tenants[tenantId];
  if (!tenant) return res.status(404).send("Tenant not found");

  let endDate = new Date(tenant.leaseEnd);
  if (isNaN(endDate)) endDate = new Date(); // fallback
  endDate.setMonth(endDate.getMonth() + (extraMonths || 1));
  tenant.leaseEnd = endDate.toISOString().split("T")[0];

  // Notify admin
  data.notifications.unshift({
    type: "lease",
    message: `${tenant.name} requested lease extension (+${extraMonths || 1} month)`,
    date: new Date().toISOString()
  });

  saveData(data);
  res.json({ success: true, newLeaseEnd: tenant.leaseEnd });
});

// ---------------------- START SERVER -------------------
app.listen(PORT, () => {
  console.log(`✅ Server running at: http://localhost:${PORT}`);
});