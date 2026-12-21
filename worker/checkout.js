// The Orthodox Lamp: Stripe embedded checkout for the shop.
// Runs on Cloudflare Workers. Needs one secret: STRIPE_SECRET_KEY (set it in Cloudflare, never in this file).
// Prices are worked out here, so nobody can change them from the browser.

const ALLOWED_ORIGINS = [
  "https://85z5yr9fyf-commits.github.io",
];
const SITE = "https://85z5yr9fyf-commits.github.io/S.R/";

const SHIRTS = { GSW: "Good Shepherd", CRS: "The Cross", THE: "Theotokos", CRU: "Crucifixion" };
const PRINTS = { PGD: "Good Shepherd (digital icon)", PCR: "The Cross", PTH: "Theotokos", PCU: "Crucifixion" };
const COLS = { b: "black", w: "white" };
const FITS = { m: "men's", w: "women's" };
const SIZES = ["XS", "S", "M", "L", "XL", "2XL", "3XL"];
const DELIVERY = {
  PO: { label: "Post", ship: { name: "Postage", cents: 1000 } },
  EX: { label: "Fast delivery", ship: { name: "Fast delivery", cents: 2000 } },
  CH: { label: "Pick up at church" },
  SC: { label: "Pick up at school" },
  OT: { label: "Pick up somewhere else (arrange by message)" },
};
const TIER = [0, 3500, 6500, 9000, 12000]; // 1 to 4 shirts, in cents
const PRINT_CENTS = 3000;

// Cheapest mix of the 1, 2, 3 and 4 shirt deals.
function shirtsPrice(n) {
  const c = [0];
  for (let i = 1; i <= n; i++) {
    c[i] = Infinity;
    for (let k = 1; k <= 4 && k <= i; k++) c[i] = Math.min(c[i], c[i - k] + TIER[k]);
  }
  return c[n];
}

function cors(origin) {
  const ok = ALLOWED_ORIGINS.includes(origin);
  return {
    "Access-Control-Allow-Origin": ok ? origin : ALLOWED_ORIGINS[0],
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Vary": "Origin",
  };
}

function json(body, status, origin) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...cors(origin) },
  });
}

// Stripe wants form encoding with bracketed keys.
function encode(obj, prefix = "", out = []) {
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined || v === null) continue;
    const key = prefix ? `${prefix}[${k}]` : k;
    if (typeof v === "object") encode(v, key, out);
    else out.push(encodeURIComponent(key) + "=" + encodeURIComponent(String(v)));
  }
  return out.join("&");
}

async function stripe(env, method, path, params) {
  const res = await fetch("https://api.stripe.com/v1/" + path, {
    method,
    headers: {
      Authorization: "Bearer " + env.STRIPE_SECRET_KEY,
      "Content-Type": "application/x-www-form-urlencoded",
      "Stripe-Version": "2024-06-20",
    },
    body: params ? encode(params) : undefined,
  });
  const data = await res.json();
  if (!res.ok) throw new Error((data.error && data.error.message) || "Stripe error");
  return data;
}

function clean(s, max) {
  return String(s || "").replace(/[\u0000-\u001f]/g, " ").trim().slice(0, max);
}

async function createSession(req, env, origin) {
  let body;
  try { body = await req.json(); } catch { return json({ error: "Bad request" }, 400, origin); }

  const items = Array.isArray(body.items) ? body.items : [];
  const delivery = DELIVERY[body.delivery] || null;
  if (!items.length || !delivery) return json({ error: "Your bag is empty or the delivery choice is missing." }, 400, origin);

  const shirtLines = [], printLines = [], codes = [];
  let shirts = 0, prints = 0;
  for (const it of items) {
    const q = Math.floor(Number(it.q));
    if (!(q >= 1 && q <= 20)) return json({ error: "Please check the quantities in your bag." }, 400, origin);
    if (it.k === "s") {
      if (!SHIRTS[it.id] || !COLS[it.col] || !FITS[it.fit] || !SIZES.includes(it.size))
        return json({ error: "One of the shirts in your bag is no longer available." }, 400, origin);
      shirts += q;
      shirtLines.push(`${q} × ${SHIRTS[it.id]}, ${COLS[it.col]}, ${FITS[it.fit]} ${it.size}`);
      for (let i = 0; i < q; i++) codes.push(`${it.id}-${it.col.toUpperCase()}${it.fit.toUpperCase()}-${it.size}`);
    } else if (it.k === "p") {
      if (!PRINTS[it.id] || it.size !== "A3")
        return json({ error: "One of the prints in your bag is no longer available." }, 400, origin);
      prints += q;
      printLines.push({ name: PRINTS[it.id], q });
      for (let i = 0; i < q; i++) codes.push(`P${it.id.slice(1)}-A3`);
    } else {
      return json({ error: "Bad item in bag." }, 400, origin);
    }
  }
  if (shirts + prints > 40) return json({ error: "For big orders please message me directly." }, 400, origin);

  const line_items = [];
  if (shirts) {
    line_items.push({
      price_data: {
        currency: "aud",
        unit_amount: shirtsPrice(shirts),
        product_data: {
          name: shirts === 1 ? "1 shirt" : `${shirts} shirts (bundle price)`,
          description: clean(shirtLines.join("; "), 900),
        },
      },
      quantity: 1,
    });
  }
  for (const p of printLines) {
    line_items.push({
      price_data: { currency: "aud", unit_amount: PRINT_CENTS, product_data: { name: `A3 art print: ${p.name}` } },
      quantity: p.q,
    });
  }

  const code = (codes.join("_") + "_" + body.delivery).replace(/[^A-Za-z0-9_-]/g, "").slice(0, 200);
  const params = {
    ui_mode: "embedded",
    mode: "payment",
    return_url: SITE + "?paid={CHECKOUT_SESSION_ID}",
    client_reference_id: code,
    line_items,
    phone_number_collection: { enabled: true },
    metadata: {
      order: clean([...shirtLines, ...printLines.map(p => `${p.q} × A3 print, ${p.name}`)].join("; "), 500),
      delivery: delivery.label,
      name: clean(body.name, 200),
      contact: clean(body.contact, 200),
    },
    payment_intent_data: { description: clean("The Orthodox Lamp order " + code, 500) },
  };
  if (delivery.ship) {
    params.shipping_address_collection = { allowed_countries: ["AU"] };
    params.shipping_options = [{
      shipping_rate_data: {
        type: "fixed_amount",
        display_name: delivery.ship.name,
        fixed_amount: { amount: delivery.ship.cents, currency: "aud" },
      },
    }];
  } else {
    params.billing_address_collection = "auto";
  }

  try {
    const s = await stripe(env, "POST", "checkout/sessions", params);
    return json({ clientSecret: s.client_secret }, 200, origin);
  } catch (e) {
    return json({ error: "Card payment isn't available right now. Please send an order request instead." }, 502, origin);
  }
}

async function sessionStatus(url, env, origin) {
  const id = url.searchParams.get("session_id") || "";
  if (!/^cs_[A-Za-z0-9_]+$/.test(id)) return json({ error: "Bad session" }, 400, origin);
  try {
    const s = await stripe(env, "GET", "checkout/sessions/" + id);
    return json({ status: s.status, payment_status: s.payment_status, email: s.customer_details && s.customer_details.email }, 200, origin);
  } catch {
    return json({ error: "Not found" }, 404, origin);
  }
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const origin = req.headers.get("Origin") || "";
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors(origin) });
    if (!env.STRIPE_SECRET_KEY) return json({ error: "Checkout isn't set up yet." }, 500, origin);
    if (req.method === "POST" && url.pathname === "/session") {
      if (origin && !ALLOWED_ORIGINS.includes(origin)) return json({ error: "Not allowed" }, 403, origin);
      return createSession(req, env, origin);
    }
    if (req.method === "GET" && url.pathname === "/status") return sessionStatus(url, env, origin);
    return json({ ok: true, service: "The Orthodox Lamp checkout" }, 200, origin);
  },
};
