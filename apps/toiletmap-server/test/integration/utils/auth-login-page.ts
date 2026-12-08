/**
 * The mock Auth0 server's login page: GET /authorize renders it, and a POST to
 * /authorize with an invalid form renders it again with the errors. Only local
 * development and Playwright see it; the integration tests use the token and
 * JWKS endpoints in auth-server.ts.
 */

export type AuthorizeParams = {
  clientId: string;
  redirectUri: string;
  state: string;
  nonce: string;
  scope: string;
  audience: string;
};

export type CustomizationFormState = {
  name: string;
  email: string;
  nickname: string;
  sub: string;
  picture: string;
  contributorName: string;
  scope: string;
  permissions: string[];
  extraPermissions: string;
  customClaims: string;
};

const escapeHtml = (value: string) =>
  value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");

const toInitials = (value: string) => {
  const trimmed = value.trim();
  if (!trimmed) {
    return "TU";
  }
  const parts = trimmed.split(/\s+/u).slice(0, 2);
  return parts.map((part) => part[0]?.toUpperCase() ?? "").join("") || "TU";
};

export const normalizePermissions = (values: string[]) => {
  return Array.from(new Set(values.map((perm) => perm.trim()).filter((perm) => perm.length > 0)));
};

export const renderLoginPage = (
  params: AuthorizeParams,
  formState: CustomizationFormState,
  errors: string[] = [],
) => {
  const { clientId, scope, audience, redirectUri, state, nonce } = params;
  const safe = {
    clientId: escapeHtml(clientId),
    scope: escapeHtml(formState.scope || scope),
    audience: escapeHtml(audience),
    redirectUri: escapeHtml(redirectUri),
    state: escapeHtml(state),
    nonce: escapeHtml(nonce),
  };

  const safeForm = {
    name: escapeHtml(formState.name),
    email: escapeHtml(formState.email),
    nickname: escapeHtml(formState.nickname),
    sub: escapeHtml(formState.sub),
    picture: escapeHtml(formState.picture),
    contributorName: escapeHtml(formState.contributorName),
    scope: escapeHtml(formState.scope),
    extraPermissions: escapeHtml(formState.extraPermissions),
    customClaims: escapeHtml(formState.customClaims),
  };

  const extraPermissions = normalizePermissions(
    formState.extraPermissions.split(/[\n,]+/u).map((value) => value.trim()),
  );
  const previewPermissions = normalizePermissions([...formState.permissions, ...extraPermissions]);
  const permissionsMarkup =
    previewPermissions.length === 0
      ? '<span class="pill pill--muted">No permissions</span>'
      : previewPermissions.map((perm) => `<span class="pill">${escapeHtml(perm)}</span>`).join("");

  const errorMarkup =
    errors.length > 0
      ? `<div class="alert">${errors
          .map((message) => `<p>${escapeHtml(message)}</p>`)
          .join("")}</div>`
      : "";

  const isPermissionChecked = (value: string) =>
    formState.permissions.includes(value) ? "checked" : "";

  const avatarInitials = escapeHtml(toInitials(formState.name));

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>Local Auth Server · Toilet Map Login</title>
    <link rel="preconnect" href="https://fonts.googleapis.com" />
    <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
    <link
      href="https://fonts.googleapis.com/css2?family=Open+Sans:wght@400;500;600;700&display=swap"
      rel="stylesheet"
    />
    <style>
      :root {
        --color-primary-navy: #0a165e;
        --color-accent-turquoise: #92f9db;
        --color-accent-pink: #ed3d62;
        --color-frost-ice: #d2fff2;
        --color-base-white: #ffffff;
        --color-neutral-grey: #807f7f;
      }

      * {
        box-sizing: border-box;
        font-family: 'Open Sans', system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
      }

      body {
        margin: 0;
        min-height: 100vh;
        background: radial-gradient(circle at top, rgba(146, 249, 219, 0.25), transparent 45%),
          radial-gradient(circle at 20% 20%, rgba(237, 61, 98, 0.12), transparent 35%),
          var(--color-primary-navy);
        color: var(--color-primary-navy);
        display: flex;
        align-items: center;
        justify-content: center;
        padding: 24px;
      }

      .auth-shell {
        width: min(1080px, 100%);
        background: var(--color-base-white);
        border-radius: 28px;
        box-shadow: 0 35px 95px rgba(10, 22, 94, 0.35);
        display: grid;
        grid-template-columns: minmax(0, 1fr) minmax(0, 1.1fr);
        overflow: hidden;
        border: 1px solid rgba(10, 22, 94, 0.08);
      }

      .auth-panel {
        padding: 48px;
        display: flex;
        flex-direction: column;
        gap: 24px;
      }

      .auth-panel--info {
        background: linear-gradient(160deg, #fefefe, #f6fbff);
        border-right: 1px solid rgba(10, 22, 94, 0.08);
      }

      .badge {
        display: inline-flex;
        align-items: center;
        gap: 8px;
        padding: 4px 12px;
        border-radius: 999px;
        border: 2px solid var(--color-accent-turquoise);
        color: var(--color-primary-navy);
        font-weight: 600;
        text-transform: uppercase;
        font-size: 0.75rem;
      }

      h1 {
        font-size: clamp(2rem, 2.4vw, 2.75rem);
        margin: 0;
        color: var(--color-primary-navy);
      }

      p {
        margin: 0;
        color: var(--color-neutral-grey);
        line-height: 1.6;
      }

      .benefits {
        list-style: none;
        margin: 0;
        padding: 0;
        display: flex;
        flex-direction: column;
        gap: 10px;
      }

      .benefits li {
        display: flex;
        align-items: center;
        gap: 10px;
        font-weight: 600;
        color: var(--color-primary-navy);
      }

      .benefits span {
        width: 32px;
        height: 32px;
        border-radius: 50%;
        background: rgba(10, 22, 94, 0.08);
        display: inline-flex;
        align-items: center;
        justify-content: center;
        font-size: 0.95rem;
      }

      .auth-panel--form {
        background: linear-gradient(180deg, rgba(146, 249, 219, 0.12), rgba(146, 249, 219, 0));
      }

      .user-card {
        display: flex;
        align-items: center;
        gap: 14px;
        padding: 20px;
        border-radius: 18px;
        background: rgba(146, 249, 219, 0.3);
        border: 2px solid rgba(10, 22, 94, 0.08);
        box-shadow: inset 0 0 0 1px rgba(146, 249, 219, 0.3);
      }

      .avatar {
        width: 56px;
        height: 56px;
        border-radius: 16px;
        background: var(--color-primary-navy);
        color: var(--color-accent-turquoise);
        display: flex;
        align-items: center;
        justify-content: center;
        font-weight: 700;
        font-size: 1.2rem;
      }

      .user-card strong {
        font-size: 1.1rem;
        color: var(--color-primary-navy);
      }

      .permissions {
        display: inline-flex;
        gap: 6px;
        flex-wrap: wrap;
        margin-top: 4px;
      }

      .pill {
        border-radius: 999px;
        padding: 4px 10px;
        font-size: 0.85rem;
        font-weight: 600;
        background: rgba(10, 22, 94, 0.08);
        color: var(--color-primary-navy);
      }

      .pill--muted {
        opacity: 0.6;
      }

      .meta {
        background: var(--color-base-white);
        border-radius: 20px;
        border: 1px solid rgba(10, 22, 94, 0.08);
        padding: 20px;
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
        gap: 12px 18px;
      }

      .meta dt {
        font-size: 0.8rem;
        font-weight: 700;
        letter-spacing: 0.04em;
        text-transform: uppercase;
        color: var(--color-neutral-grey);
        margin: 0 0 4px;
      }

      .meta dd {
        margin: 0;
        color: var(--color-primary-navy);
        font-weight: 600;
        word-break: break-word;
      }

      form {
        display: flex;
        flex-direction: column;
        gap: 16px;
      }

      .form-section {
        background: rgba(255, 255, 255, 0.85);
        border: 1px solid rgba(10, 22, 94, 0.08);
        border-radius: 18px;
        padding: 20px;
        display: flex;
        flex-direction: column;
        gap: 16px;
      }

      .form-section h3 {
        margin: 0;
        font-size: 1rem;
        text-transform: uppercase;
        letter-spacing: 0.08em;
        color: rgba(10, 22, 94, 0.7);
      }

      .field {
        display: flex;
        flex-direction: column;
        gap: 6px;
      }

      .field label {
        font-weight: 600;
        color: var(--color-primary-navy);
      }

      .field input,
      .field textarea {
        width: 100%;
        border-radius: 10px;
        border: 1px solid rgba(10, 22, 94, 0.2);
        padding: 10px 12px;
        font-size: 0.95rem;
        background: var(--color-base-white);
      }

      .field textarea {
        min-height: 64px;
        font-family: inherit;
        resize: vertical;
      }

      .field-help {
        font-size: 0.85rem;
        color: var(--color-neutral-grey);
      }

      .toggle-grid {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(160px, 1fr));
        gap: 10px;
      }

      .pill-toggle {
        display: flex;
        align-items: center;
        gap: 8px;
        border: 1px solid rgba(10, 22, 94, 0.2);
        border-radius: 999px;
        padding: 8px 14px;
        font-weight: 600;
        cursor: pointer;
      }

      .pill-toggle input {
        accent-color: var(--color-primary-navy);
      }

      .alert {
        border-radius: 16px;
        border: 2px solid rgba(237, 61, 98, 0.3);
        background: rgba(237, 61, 98, 0.1);
        padding: 16px;
        color: var(--color-primary-navy);
      }

      .alert p {
        margin: 0;
        font-weight: 600;
        color: var(--color-primary-navy);
      }

      button {
        width: 100%;
        padding: 16px 20px;
        border-radius: 999px;
        border: none;
        font-size: 1rem;
        font-weight: 700;
        cursor: pointer;
        color: var(--color-primary-navy);
        background: var(--color-accent-turquoise);
        box-shadow: 0 18px 30px rgba(146, 249, 219, 0.4);
        transition: transform 150ms ease, box-shadow 150ms ease, background 150ms ease;
      }

      button:hover {
        transform: translateY(-2px);
        box-shadow: 0 25px 35px rgba(146, 249, 219, 0.55);
      }

      button:active {
        transform: translateY(0);
      }

      small {
        font-size: 0.85rem;
        color: var(--color-neutral-grey);
        text-align: center;
      }

      .footnote {
        margin-top: auto;
        border-top: 1px solid rgba(10, 22, 94, 0.08);
        padding-top: 16px;
      }

      @media (max-width: 1100px) {
        .auth-shell {
          grid-template-columns: 1fr;
        }

        .auth-panel--info {
          border-right: none;
          border-bottom: 1px solid rgba(10, 22, 94, 0.08);
        }
      }

      @media (max-width: 560px) {
        body {
          padding: 12px;
        }

        .auth-panel {
          padding: 24px;
        }

        .benefits span {
          display: none;
        }
      }
    </style>
  </head>
  <body>
    <div class="auth-shell">
      <div class="auth-panel auth-panel--info">
        <span class="badge">Toilet Map Admin</span>
        <div>
          <h1>Sign in to Toilet Map</h1>
          <p>Authenticate with the local OAuth server to access dataset management, audit trails, and contributor tooling.</p>
        </div>
        <ul class="benefits">
          <li><span>01</span>Manage loos and areas</li>
          <li><span>02</span>Review audit history</li>
          <li><span>03</span>Configure contributor access</li>
        </ul>
        <div class="footnote">
          <small>This flow mirrors the production Auth0 experience so you can test securely in development.</small>
        </div>
      </div>
      <div class="auth-panel auth-panel--form">
        <div class="user-card">
          <div class="avatar" data-preview="avatar">${avatarInitials}</div>
          <div>
            <strong data-preview="name">${safeForm.name}</strong>
            <div data-preview="email">${safeForm.email}</div>
            <div class="permissions" data-preview="permissions">${permissionsMarkup}</div>
          </div>
        </div>

        <dl class="meta">
          <div>
            <dt>Client ID</dt>
            <dd>${safe.clientId}</dd>
          </div>
          <div>
            <dt>Audience</dt>
            <dd>${safe.audience}</dd>
          </div>
          <div>
            <dt>Scope</dt>
            <dd data-preview="scope">${safe.scope}</dd>
          </div>
        </dl>

        ${errorMarkup}

        <form method="post" action="/authorize" id="auth-form" novalidate>
          <div class="form-section">
            <h3>Identity</h3>
            <div class="field">
              <label for="user_name">Full name</label>
              <input id="user_name" name="user_name" value="${safeForm.name}" data-preview-source="name" />
            </div>
            <div class="field">
              <label for="user_email">Email</label>
              <input id="user_email" name="user_email" type="email" value="${safeForm.email}" data-preview-source="email" />
            </div>
            <div class="field">
              <label for="user_sub">Subject (sub)</label>
              <input id="user_sub" name="user_sub" value="${safeForm.sub}" />
              <span class="field-help">Matches Auth0 user_id. Useful for impersonation.</span>
            </div>
            <div class="field">
              <label for="user_nickname">Nickname</label>
              <input id="user_nickname" name="user_nickname" value="${safeForm.nickname}" />
            </div>
            <div class="field">
              <label for="user_picture">Avatar URL (optional)</label>
              <input id="user_picture" name="user_picture" value="${safeForm.picture}" data-preview-source="picture" />
            </div>
          </div>

          <div class="form-section">
            <h3>Permissions</h3>
            <div class="toggle-grid">
              <label class="pill-toggle">
                <input type="checkbox" name="permissions" value="access:admin" ${isPermissionChecked("access:admin")} />
                <span>access:admin</span>
              </label>
            </div>
            <div class="field">
              <label for="extra_permissions">Extra permissions</label>
              <textarea id="extra_permissions" name="extra_permissions" data-preview-source="permissions">${safeForm.extraPermissions}</textarea>
              <span class="field-help">Comma or newline separated. Useful for experimental flags.</span>
            </div>
            <div class="field">
              <label for="contributor_name">Contributor name</label>
              <input id="contributor_name" name="contributor_name" value="${safeForm.contributorName}" />
              <span class="field-help">Populates <code>app_metadata.contributor_name</code>.</span>
            </div>
          </div>

          <div class="form-section">
            <h3>Tokens</h3>
            <div class="field">
              <label for="scope">Scope</label>
              <input id="scope" name="scope" value="${safeForm.scope}" data-preview-source="scope" />
              <span class="field-help">Defaults to requested scope. Supports space separated values.</span>
            </div>
            <div class="field">
              <label for="custom_claims">Custom claim overrides (JSON)</label>
              <textarea id="custom_claims" name="custom_claims" spellcheck="false">${safeForm.customClaims}</textarea>
              <span class="field-help" data-json-error></span>
            </div>
          </div>

          <input type="hidden" name="client_id" value="${safe.clientId}" />
          <input type="hidden" name="redirect_uri" value="${safe.redirectUri}" />
          <input type="hidden" name="state" value="${safe.state}" />
          <input type="hidden" name="nonce" value="${safe.nonce}" />
          <input type="hidden" name="audience" value="${safe.audience}" />

          <button type="submit" data-preview="submit-label">Continue as ${safeForm.name}</button>
        </form>

        <small>Local auth server · Simulated Auth0 login</small>
      </div>
    </div>
    <script>
      (function() {
        const form = document.getElementById('auth-form');
        if (!form) return;

        const preview = {
          name: document.querySelector('[data-preview="name"]'),
          email: document.querySelector('[data-preview="email"]'),
          avatar: document.querySelector('[data-preview="avatar"]'),
          permissions: document.querySelector('[data-preview="permissions"]'),
          scope: document.querySelector('[data-preview="scope"]'),
          submit: document.querySelector('[data-preview="submit-label"]'),
        };

        const inputs = form.querySelectorAll('[data-preview-source]');
        const checkboxSelector = 'input[name="permissions"]';

        const renderPermissions = () => {
          const checked = Array.from(form.querySelectorAll(checkboxSelector))
            .filter((input) => input instanceof HTMLInputElement && input.checked)
            .map((input) => (input as HTMLInputElement).value.trim());
          const extrasField = form.querySelector('textarea[name="extra_permissions"]') as HTMLTextAreaElement | null;
          const extras = extrasField?.value
            ? extrasField.value
                .split(/[\n,]+/)
                .map((value) => value.trim())
                .filter(Boolean)
            : [];
          const values = Array.from(new Set([...checked, ...extras]));
          if (preview.permissions) {
            preview.permissions.innerHTML = values.length
              ? values.map((value) => '<span class="pill">' + value + '</span>').join('')
              : '<span class="pill pill--muted">No permissions</span>';
          }
        };

        const updatePreview = () => {
          const nameInput = form.querySelector('input[name="user_name"]') as HTMLInputElement | null;
          const emailInput = form.querySelector('input[name="user_email"]') as HTMLInputElement | null;
          const scopeInput = form.querySelector('input[name="scope"]') as HTMLInputElement | null;
          const name = nameInput?.value?.trim() || 'Test User';
          const email = emailInput?.value?.trim() || 'test@localhost';
          if (preview.name) preview.name.textContent = name;
          if (preview.email) preview.email.textContent = email;
          if (preview.submit) preview.submit.textContent = 'Continue as ' + name;
          if (preview.scope && scopeInput) preview.scope.textContent = scopeInput.value || '${escapeHtml(scope)}';
          if (preview.avatar) {
            const initials = name
              .split(/s+/)
              .slice(0, 2)
              .map((part) => part.charAt(0).toUpperCase())
              .join('') || 'TU';
            preview.avatar.textContent = initials;
          }
        };

        inputs.forEach((input) => {
          input.addEventListener('input', () => {
            if ((input as HTMLElement).dataset.previewSource === 'permissions') {
              renderPermissions();
            } else {
              updatePreview();
            }
          });
        });

        form.querySelectorAll(checkboxSelector).forEach((checkbox) => {
          checkbox.addEventListener('change', renderPermissions);
        });

        const customClaimsField = form.querySelector('textarea[name="custom_claims"]') as HTMLTextAreaElement | null;
        const errorTarget = document.querySelector('[data-json-error]');
        form.addEventListener('submit', (event) => {
          if (!customClaimsField) return;
          if (!customClaimsField.value.trim()) {
            if (errorTarget) errorTarget.textContent = '';
            return;
          }
          try {
            const parsed = JSON.parse(customClaimsField.value);
            if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
              throw new Error('Custom claim overrides must be a JSON object.');
            }
            if (errorTarget) errorTarget.textContent = '';
          } catch (error) {
            event.preventDefault();
            if (errorTarget) {
              errorTarget.textContent = 'Provide a valid JSON object (e.g. {"app_metadata": {"department": "ops"}}).';
            }
          }
        });

        renderPermissions();
        updatePreview();
      })();
    </script>
  </body>
</html>`;
};
