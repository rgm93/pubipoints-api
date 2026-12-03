// File: functions/validate-drink.ts
import { createClient } from "npm:@supabase/supabase-js@2.39.4";

const supabase = createClient(
  Deno.env.get("SUPABASE_URL")!,
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!   // ← super‑user, bypasses RLS
);

/**
 * Expected payload:
 * {
 *   "client_user_id": "uuid of the customer",
 *   "pub_id":        "uuid of the pub",
 *   "points":        integer (points to add),
 *   "code":          "digital validation code"
 * }
 */
Deno.serve(async (req: Request) => {
  try {
    const payload = await req.json();
    const { client_user_id, pub_id, points, code } = payload;

    // -------------------------------------------------------------
    // 1️⃣  VALIDATE THE DIGITAL CODE (example stub – replace with real logic)
    // -------------------------------------------------------------
    const { data: codeRow, error: codeErr } = await supabase
      .from("brewpay_transactions")          // or whatever table stores the code
      .select("id, status")
      .eq("pub_id", pub_id)
      .eq("transaction_code", code)
      .single();

    if (codeErr) throw new Error(`Code lookup failed: ${codeErr.message}`);
    if (codeRow?.status !== "pending") throw new Error("Code already used or invalid");

    // -------------------------------------------------------------
    // 2️⃣  MARK CODE AS VALIDATED (optional)
    // -------------------------------------------------------------
    await supabase
      .from("brewpay_transactions")
      .update({ status: "validated", validated_at: "now()", validated_by: payload.waiter_user_id })
      .eq("id", codeRow.id);

    // -------------------------------------------------------------
    // 3️⃣  UPSET USER POINTS (no RLS – service role)
    // -------------------------------------------------------------
    const { error: upsertErr } = await supabase
      .from("user_pub_points")
      .upsert(
        {
          user_id: client_user_id,
          pub_id,
          points,                     // you can add to existing points with a custom query if needed
        },
        { onConflict: "user_id,pub_id" }   // ensures one row per user‑pub pair
      );

    if (upsertErr) throw upsertErr;

    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  } catch (e) {
    return new Response(JSON.stringify({ error: e.message }), {
      status: 400,
      headers: { "Content-Type": "application/json" },
    });
  }
});