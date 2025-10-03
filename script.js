// ---------------- LOGIN ----------------
async function login() {
  const username = document.getElementById("username").value.trim();
  const password = document.getElementById("password").value.trim();

  if (!username || !password) {
    return alert("Please enter both username and password.");
  }

  try {
    const res = await fetch("/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username, password }) // ✅ remove role
    });

    if (!res.ok) throw new Error(await res.text());
    const data = await res.json();

    // Save session
    localStorage.setItem("role", data.role);
    localStorage.setItem("username", data.username);

    // Redirect to dashboards
    if (data.role === "tenant") {
      window.location.href = `rental.html?tenant=${data.username}`;
    } else if (data.role === "admin") {
      window.location.href = "admin.html";
    }
  } catch (err) {
    alert("Login failed: " + err.message);
  }
}

// ---------------- SIGNUP ----------------
async function signup() {
  const name = document.getElementById("signupName").value.trim();
  const username = document.getElementById("signupUsername").value.trim();
  const password = document.getElementById("signupPassword").value.trim();
  const leaseEnd = document.getElementById("leaseEnd").value;

  if (!name || !username || !password || !leaseEnd) {
    return alert("Please fill in all fields.");
  }

  try {
    const res = await fetch("/signup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, username, password, leaseEnd })
    });

    if (!res.ok) throw new Error(await res.text());
    const data = await res.json();

    alert("Account created successfully! Please log in.");
    toggleSignup(); // Hide signup form after success
  } catch (err) {
    alert("Signup failed: " + err.message);
  }
}

// ---------------- TOGGLE SIGNUP FORM ----------------
function toggleSignup() {
  const form = document.getElementById("signup-form");
  form.style.display = form.style.display === "none" || form.style.display === "" 
    ? "block" 
    : "none";
}

// ---------------- LOAD TENANT DATA ----------------
async function loadTenantData() {
  const tenant = new URLSearchParams(window.location.search).get("tenant");
  if (!tenant) return;

  try {
    const res = await fetch(`/api/tenant/${tenant}`);
    if (!res.ok) throw new Error(await res.text());
    const data = await res.json();

    // Fill tenant info
    document.getElementById("tenantName").textContent = data.name;
    document.getElementById("rentAmount").textContent = data.rentDue.toFixed(2);
    document.getElementById("lateFee").textContent = data.lateFee.toFixed(2);

    // Status
    const statusEl = document.getElementById("rentStatus");
    if (data.rentDue + data.lateFee > 0) {
      statusEl.textContent = "Due";
      statusEl.className = "status-due";
    } else {
      statusEl.textContent = "Paid";
      statusEl.className = "status-paid";
    }

    // Lease countdown
    const leaseEnd = new Date(data.leaseEnd);
    const today = new Date();
    const diff = Math.ceil((leaseEnd - today) / (1000 * 60 * 60 * 24));
    document.getElementById("leaseCountdown").textContent =
      diff > 0 ? `${diff} days` : "Expired";

    // Payment history
    const historyList = document.getElementById("historyList");
    historyList.innerHTML = "";
    if (data.paymentHistory.length > 0) {
      data.paymentHistory.forEach(p => {
        const item = document.createElement("div");
        item.textContent = `${p.date} - ${p.method} - $${p.amount}`;
        historyList.appendChild(item);
      });
    } else {
      historyList.innerHTML = "<p>No payments yet.</p>";
    }
  } catch (err) {
    alert("Error loading tenant data: " + err.message);
  }
}

// ---------------- PAY RENT ----------------
async function payRent(amount, method) {
  const tenant = new URLSearchParams(window.location.search).get("tenant");
  if (!tenant) return alert("Tenant not specified");

  try {
    const res = await fetch("/pay", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ tenantId: tenant, amount, method })
    });
    if (!res.ok) throw new Error(await res.text());

    alert("Payment successful!");
    loadTenantData(); // Refresh dashboard
  } catch (err) {
    alert("Payment failed: " + err.message);
  }
}

// ---------------- LOGOUT ----------------
document.addEventListener("DOMContentLoaded", () => {
  const logoutBtn = document.getElementById("logoutBtn");
  if (logoutBtn) {
    logoutBtn.addEventListener("click", () => {
      localStorage.clear();
      window.location.href = "index.html"; // back to login
    });
  }

  // Load tenant data if on rental.html
  if (document.getElementById("tenantName")) {
    loadTenantData();
  }
});