import axios from "axios";
import * as cheerio from "cheerio";
import pLimit from "p-limit";
import { CookieJar } from "tough-cookie";
import { wrapper } from "axios-cookiejar-support";

const BASE = "https://e-consultaruc.sunat.gob.pe";

// TOKEN TEMPORAL
// Puede expirar en cualquier momento
const TOKEN =
  "q4n1ka51bto7dcyakevvflt1whdm7p5z8apjouqstlatxa54i6lp";

const CONCURRENCIA = 3;
const TIMEOUT = 20000;
const REINTENTOS = 2;

const cache = new Map();

const jar = new CookieJar();

const client = wrapper(
  axios.create({
    baseURL: BASE,
    jar,
    withCredentials: true,
    timeout: TIMEOUT,
    responseType: "text",
    responseEncoding: "latin1",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      "User-Agent": "Mozilla/5.0",
      "Accept-Language": "es-PE,es;q=0.9",
      "Accept-Encoding": "gzip, deflate",
      Connection: "keep-alive",
      Origin: BASE,
      Referer: `${BASE}/cl-ti-itmrconsruc/FrameCriterioBusquedaWeb.jsp`,
    },
  })
);

function clean(text = "") {
  return text.replace(/\s+/g, " ").trim();
}

async function postSunat(payloadObj, intento = 0) {
  try {
    const payload = new URLSearchParams(payloadObj).toString();

    const { data } = await client.post(
      "/cl-ti-itmrconsruc/jcrS00Alias",
      payload
    );

    return data;
  } catch (err) {
    if (intento < REINTENTOS) {
      await new Promise((r) =>
        setTimeout(r, 300 * 2 ** intento)
      );

      return postSunat(payloadObj, intento + 1);
    }

    throw err;
  }
}

function parseDatosRuc(html) {
  const $ = cheerio.load(html, {
    decodeEntities: false,
  });

  const data = {};

  $(".list-group-item").each((_, item) => {
    const $item = $(item);

    const label = clean(
      $item.find("h4").first().text()
    ).replace(/:$/, "");

    if (!label) return;

    const values = [];

    $item
      .find(
        ".col-sm-7 p, .col-sm-7 h4, .col-sm-7 td, .col-sm-3 p"
      )
      .each((_, el) => {
        const value = clean($(el).text());

        if (value) values.push(value);
      });

    if (values.length) {
      data[label] =
        values.length === 1 ? values[0] : values;
    }
  });

  const fechaConsulta = clean(
    $(".panel-footer small").text()
  );

  if (fechaConsulta) {
    data.fechaConsulta = fechaConsulta;
  }

  return data;
}

function parseSucursales(html) {
  const $ = cheerio.load(html, {
    decodeEntities: false,
  });

  const sucursales = [];

  $("table tr").each((_, row) => {
    const cols = $(row)
      .find("td")
      .map((_, td) => clean($(td).text()))
      .get()
      .filter(Boolean);

    if (cols.length >= 2) {
      sucursales.push({
        columnas: cols,
      });
    }
  });

  return sucursales;
}

function extraerPayloadLocalesAnexos(html) {
  const $ = cheerio.load(html, {
    decodeEntities: false,
  });

  let form = $("form[name='formLocAnex']");

  if (!form.length) {
    form = $("input[value='getLocAnex']").closest(
      "form"
    );
  }

  if (!form.length) {
    return null;
  }

  const payload = {};

  form.find("input").each((_, input) => {
    const name = $(input).attr("name");

    if (!name) return;

    payload[name] =
      $(input).attr("value") || "";
  });

  return payload;
}

async function consultarDatosRuc(ruc) {
  const html = await postSunat({
    accion: "consPorRuc",
    razSoc: "",
    nroRuc: ruc,
    nrodoc: "",
    token: TOKEN,
    contexto: "ti-it",
    modo: "1",
    rbtnTipo: "1",
    search1: ruc,
    tipdoc: "1",
    search2: "",
    search3: "",
    codigo: "",
  });

  return {
    html,
    data: parseDatosRuc(html),
  };
}

async function consultarSucursales(htmlPrincipal) {
  const payload =
    extraerPayloadLocalesAnexos(htmlPrincipal);

  if (!payload) {
    return [];
  }

  const html = await postSunat(payload);

  return parseSucursales(html);
}

async function consultarRuc(ruc, full = false) {
  const cacheKey = `${ruc}:${full}`;

  if (cache.has(cacheKey)) {
    return cache.get(cacheKey);
  }

  try {
    const principal =
      await consultarDatosRuc(ruc);

    const out = {
      ruc,
      ok:
        Object.keys(principal.data).length > 1,
      data: principal.data,
    };

    if (full) {
      out.sucursales =
        await consultarSucursales(
          principal.html
        );
    }

    cache.set(cacheKey, out);

    return out;
  } catch (err) {
    return {
      ruc,
      ok: false,
      error: err.message,
    };
  }
}

async function main() {
  const args = process.argv.slice(2);

  const full = args.includes("--full");

  const rucs = [
    ...new Set(
      args.filter((x) => /^\d{11}$/.test(x))
    ),
  ];

  if (!rucs.length) {
    console.log("Uso:");
    console.log(
      "node test.js 20512528458"
    );
    console.log(
      "node test.js 20512528458 --full"
    );

    process.exit(1);
  }

  const limit = pLimit(CONCURRENCIA);

  console.time("Tiempo total");

  const resultados = await Promise.all(
    rucs.map((ruc) =>
      limit(() =>
        consultarRuc(ruc, full)
      )
    )
  );

  console.timeEnd("Tiempo total");

  console.log(
    JSON.stringify(resultados, null, 2)
  );
}

main();