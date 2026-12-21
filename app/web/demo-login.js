'use strict';

// Only the built-in loopback demo has a shared administrator account.
function configureDemoLogin(authMode, signIn) {
  const demo = document.getElementById('demo');
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
  demo.hidden = !local || authMode !== 'demo';
  if (demo.hidden) return;

  const credentials = { username: 'admin', password: 'local-demo' };
  demo.onclick = () => signIn(credentials);
  const { username, password } = document.getElementById('login').elements;
  // The health check can finish after a user or password manager has typed.
  if (username.value || password.value) return;
  username.defaultValue = credentials.username;
  password.defaultValue = credentials.password;
}
