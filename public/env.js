const envForm = document.getElementById("env-form");
const envBtn = document.getElementById("env-btn");

envForm.addEventListener("submit", async (event) => {
  event.preventDefault();

  const target = document.getElementById("env-target").value;
  const key = document.getElementById("env-key").value.trim();
  const value = document.getElementById("env-value").value;

  if (!target || !key) {
    alert("Please select a file and enter a key");
    return;
  }

  envBtn.disabled = true;

  try {
    const res = await fetch("/release_automation/api/env", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ target, key, value }),
    });
    if (res.status === 401) {
      window.location.href = "/release_automation/login";
      return;
    }
    const data = await res.json();
    alert(data.message || (data.ok ? "Env variable appended" : "Failed to append env variable"));
    if (data.ok) {
      envForm.reset();
    }
  } catch (err) {
    alert("Failed to append env variable");
  } finally {
    envBtn.disabled = false;
  }
});
