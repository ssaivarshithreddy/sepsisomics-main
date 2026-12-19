import { createClient } from "@supabase/supabase-js";
import { config, isSupabaseConfigured } from "./env.js";

let publicClient = null;
let adminClient = null;

const clientOptions = {
  auth: {
    autoRefreshToken: false,
    persistSession: false,
  },
};

export function getSupabasePublic() {
  if (!isSupabaseConfigured()) {
    throw new Error("Supabase environment variables are not configured.");
  }
  if (!publicClient) {
    publicClient = createClient(config.supabaseUrl, config.supabaseAnonKey, clientOptions);
  }
  return publicClient;
}

export function getSupabaseAdmin() {
  if (!isSupabaseConfigured()) {
    throw new Error("Supabase environment variables are not configured.");
  }
  if (!adminClient) {
    adminClient = createClient(config.supabaseUrl, config.supabaseServiceRoleKey, clientOptions);
  }
  return adminClient;
}
