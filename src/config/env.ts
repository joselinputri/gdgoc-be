import dotenv from 'dotenv';
import path from 'path';

dotenv.config();

export const env = {
  port: Number(process.env.PORT || 4000),
  nodeEnv: process.env.NODE_ENV || 'development',
  corsOrigin: process.env.CORS_ORIGIN || '*',
  // If DATABASE_URL is set (e.g. Supabase PostgreSQL on Vercel), Postgres is used automatically.
  // If empty, falls back to local SQLite for offline-safe DEMO_MODE=1.
  databaseUrl: process.env.DATABASE_URL || '',
  databasePath: process.env.DATABASE_PATH
    ? path.resolve(process.cwd(), process.env.DATABASE_PATH)
    : path.resolve(process.cwd(), 'data/lahirlagi.db'),
  geminiApiKey: process.env.GEMINI_API_KEY || '',
  geminiModel: process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite',
  aiTimeoutMs: Number(process.env.AI_TIMEOUT_MS || 8000),
  demoMode: process.env.DEMO_MODE === '1' || process.env.DEMO_MODE === 'true',
  supabaseUrl: process.env.SUPABASE_URL || '',
  supabaseAnonKey: process.env.SUPABASE_ANON_KEY || '',
  supabaseServiceRoleKey: process.env.SUPABASE_SERVICE_ROLE_KEY || '',
  supabaseBucket: process.env.SUPABASE_STORAGE_BUCKET || 'lahirlagi-uploads',
  jwtSecret: process.env.JWT_SECRET || 'lahirlagi-dev-jwt-secret-change-in-production-2026',
};
