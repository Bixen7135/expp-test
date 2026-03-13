# Replit Deploy Guide

## What is configured
- One web process serves both API and frontend from `backend`.
- Frontend is built into `frontend/dist`.
- Backend serves `frontend/dist` and all `/api/*` routes from the same port.
- Replit config files are included: `.replit` and `replit.nix`.

## Required secrets in Replit
Set these in **Secrets** before running/deploying:

- `OPENAI_API_KEY`
- `VITE_SUPABASE_URL`
- `VITE_SUPABASE_ANON_KEY`

Optional:
- `FRONTEND_URL` (comma-separated origins, if you need strict CORS)

You can use `backend/.env.example` and `frontend/.env.example` as templates.

## Run inside Replit workspace
The default Run button uses:

```bash
npm run start:replit
```

This command installs dependencies, builds frontend/backend, then starts the server.

## Deployment settings
Configured in `.replit`:

- Build command: `npm run install:all && npm run build`
- Run command: `npm run start`
- App port: `3000`

## Notes
- DOCX export requires `pandoc` (already included in `replit.nix`).
- PDF export uses `xelatex` and is supported out of the box (`texlive` is included in `replit.nix`).
