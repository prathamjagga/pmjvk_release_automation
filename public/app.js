const deployForm = document.getElementById("deploy-form");
const deployBtn = document.getElementById("deploy-btn");
const logsEl = document.getElementById("logs");

let logsStarted = false;
let busy = false;
let streamReady = false;

function setBusy(nextBusy) {
  busy = nextBusy;
  deployBtn.disabled = busy || !streamReady;
  deployBtn.textContent = busy ? "Deploying..." : "Deploy";
}

function appendLog(line) {
  if (!logsStarted) {
    logsEl.textContent = "";
    logsStarted = true;
  }
  logsEl.textContent += `${line}\n`;
  logsEl.scrollTop = logsEl.scrollHeight;
}

const events = new EventSource("/release_automation/api/events");
events.onopen = () => {
  streamReady = true;
  setBusy(busy);
};
events.onmessage = (event) => {
  const payload = JSON.parse(event.data);
  if (payload.type === "log") {
    appendLog(payload.line);
  }
  if (payload.type === "status") {
    setBusy(Boolean(payload.busy));
  }
};
events.onerror = () => {
  streamReady = false;
  setBusy(busy);
};

async function refreshStatus() {
  try {
    const res = await fetch("/release_automation/api/status");
    if (res.status === 401) {
      window.location.href = "/release_automation/login";
      return;
    }
    const data = await res.json();
    setBusy(Boolean(data.busy));
  } catch (_err) {
    // Keep the current button state if status cannot be fetched.
  }
}

deployForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (busy) return;

  const target = document.getElementById("target").value;
  if (!target) {
    alert("Please select an application");
    return;
  }

  setBusy(true);

  try {
    const res = await fetch("/release_automation/api/deploy", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ target, environment: "qa" }),
    });
    if (res.status === 401) {
      window.location.href = "/release_automation/login";
      return;
    }
    const data = await res.json();
    alert(data.message || (data.ok ? "Deployment succeeded" : "Deployment failed"));
  } catch (err) {
    appendLog(`ERROR: ${err.message}`);
    alert("Deployment failed");
  } finally {
    await refreshStatus();
  }
});

setBusy(false);
refreshStatus();
