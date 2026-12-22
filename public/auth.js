async function loadAuthBar() {
  const userEl = document.getElementById("auth-user");
  if (!userEl) return;

  try {
    const res = await fetch("/release_automation/api/me");
    if (res.status === 401) {
      window.location.href = "/release_automation/login";
      return;
    }
    const data = await res.json();
    userEl.textContent = data.username || "";
  } catch (_err) {
    window.location.href = "/release_automation/login";
  }
}

loadAuthBar();
