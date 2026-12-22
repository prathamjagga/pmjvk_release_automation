const errorEl = document.getElementById("login-error");
const error = new URLSearchParams(window.location.search).get("error");

const messages = {
  denied: "This GitHub account is not allowed to access release automation.",
  oauth: "GitHub sign-in failed. Please try again.",
};

if (error && messages[error]) {
  errorEl.hidden = false;
  errorEl.textContent = messages[error];
}
