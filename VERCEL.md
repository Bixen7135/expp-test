# Vercel Deploy Guide

## What is configured
- Frontend is deployed from `frontend/dist`.
- Vercel serverless API is available at `/api/openai/chat`.
- SPA fallback is configured in `vercel.json`.
- DOCX export has browser fallback if `/api/export` is unavailable.

## Required environment variables in Vercel
- `OPENAI_API_KEY`
- `VITE_SUPABASE_URL`
- `VITE_SUPABASE_ANON_KEY`

## Deploy steps
1. Push this repository to GitHub.
2. In Vercel, create a new project from this repository.
3. Keep project root as repository root.
4. Vercel will use `vercel.json` automatically:
   - install: `npm install --prefix frontend`
   - build: `npm run build --prefix frontend`
   - output: `frontend/dist`
5. Add required environment variables in Project Settings.
6. Run deploy.

## Notes
- `/api/openai/chat` is server-side and keeps OpenAI key hidden.
- `/api/export` is optional for Vercel deployment; frontend falls back to browser DOCX generation.
