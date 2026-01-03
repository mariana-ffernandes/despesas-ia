const express = require("express");
const twilio = require("twilio");
const { open } = require("sqlite");
const sqlite3 = require("sqlite3");

const app = express();
app.use(express.urlencoded({ extended: false }));


function normalizarTexto(texto) {
  return texto
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

// ---------- CATEGORIAS ----------
const CATEGORIAS = [
  {
    nome: "alimentação",
    palavras: [
      "mercado",
      "comida",
      "almoço",
      "almoco",
      "jantar",
      "lanche",
      "ifood",
    ],
  },
  {
    nome: "transporte",
    palavras: ["gasolina", "uber", "99", "ônibus", "onibus", "metrô", "metro"],
  },
  { nome: "lazer", palavras: ["cinema", "bar", "show", "netflix", "spotify"] },
  { nome: "contas", palavras: ["luz", "água", "agua", "internet", "aluguel"] },
];

function categorizar(descricao) {
  const texto = normalizarTexto(descricao);
  for (const cat of CATEGORIAS) {
    if (cat.palavras.some((p) => texto.includes(p))) {
      return cat.nome;
    }
  }
  return "outros";
}


// ---------- PARSER ----------
function parseMensagem(texto) {
  const normalizado = normalizarTexto(texto);

  if (normalizado.includes("relatorio")) {
    return { tipo: "relatorio" };
  }

  if (
    normalizado.includes("apagar ultimo gasto") ||
    normalizado === "apagar" ||
    normalizado.includes("apagar ultimo")
  ) {
    return { tipo: "apagar" };
  }

  const match = texto.match(/(\d+(?:[.,]\d{1,2})?)/);
  if (!match) return { tipo: "erro" };

  const valor = Number(match[1].replace(",", "."));
  const descricao = texto.replace(match[1], "").replace(/reais?/gi, "").trim();

  return {
    tipo: "gasto",
    valor,
    descricao,
    categoria: categorizar(descricao),
  };
}

(async () => {
  const db = await open({
    filename: "gastos.db",
    driver: sqlite3.Database,
  });

  await db.exec(`
CREATE TABLE IF NOT EXISTS gastos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  telefone TEXT,
  valor REAL,
  categoria TEXT,
  descricao TEXT,
  data TEXT
)
  `);

  app.post("/whatsapp", async (req, res) => {
    const telefone = req.body.From;
    const mensagem = req.body.Body;
    const twiml = new twilio.twiml.MessagingResponse();
    const parsed = parseMensagem(mensagem);

    if (parsed.tipo === "erro") {
      twiml.message("Não entendi 😅\nExemplo: mercado 250 ou relatorio");
      return res.type("text/xml").send(twiml.toString());
    }

    if (parsed.tipo === "apagar") {
      const ultimo = await db.get(`
SELECT * FROM gastos
WHERE telefone = ?
ORDER BY data DESC
LIMIT 1
  `, telefone);

      if (!ultimo) {
        twiml.message("⚠️ Não encontrei nenhum gasto para apagar.");
        return res.type("text/xml").send(twiml.toString());
      }

      await db.run("DELETE FROM gastos WHERE id = ?", ultimo.id);

      twiml.message(
        `🗑️ Último gasto removido:\n${
          ultimo.descricao
        } – R$ ${ultimo.valor.toFixed(2)} (${ultimo.categoria})`
      );

      return res.type("text/xml").send(twiml.toString());
    }

    if (parsed.tipo === "gasto") {
      await db.run(
        "INSERT INTO gastos (telefone, valor, categoria, descricao, data) VALUES (?, ?, ?, ?, datetime('now'))",
        telefone,
        parsed.valor,
        parsed.categoria,
        parsed.descricao
      );

      twiml.message(
        `✅ ${parsed.descricao} – R$ ${parsed.valor.toFixed(2)}\nCategoria: ${
          parsed.categoria
        }`
      );
      return res.type("text/xml").send(twiml.toString());
    }

    if (parsed.tipo === "relatorio") {
      const agora = new Date();
      const mesAtual = agora.getMonth() + 1;
      const anoAtual = agora.getFullYear();

      const rows = await db.all(
        `
  SELECT * FROM gastos
  WHERE telefone = ?
    AND strftime('%m', data) = '${String(mesAtual).padStart(2, "0")}'
    AND strftime('%Y', data) = '${anoAtual}'
  ORDER BY data ASC
`,
        telefone
      );

      if (rows.length === 0) {
        twiml.message("📊 Relatório do mês\n\nNenhum gasto registrado ainda.");
        return res.type("text/xml").send(twiml.toString());
      }

      const categorias = {};
      let total = 0;

      for (const r of rows) {
        if (!categorias[r.categoria]) {
          categorias[r.categoria] = [];
        }
        categorias[r.categoria].push(r);
        total += r.valor;
      }

      const nomeMes = agora.toLocaleString("pt-BR", { month: "long" });
      let texto = `📊 Relatório – ${
        nomeMes.charAt(0).toUpperCase() + nomeMes.slice(1)
      }\n`;

      const emojis = {
        alimentação: "🍔",
        transporte: "🚗",
        lazer: "🎬",
        contas: "💡",
        outros: "📦",
      };

      for (const categoria in categorias) {
        texto += `\n${emojis[categoria] || "📁"} ${
          categoria.charAt(0).toUpperCase() + categoria.slice(1)
        }\n`;

        for (const item of categorias[categoria]) {
          const data = new Date(item.data);
          const dataFormatada = data.toLocaleDateString("pt-BR");
          texto += `• ${dataFormatada} – ${
            item.descricao
          } – R$ ${item.valor.toFixed(2)}\n`;
        }
      }

      texto += `\n------------------------\n💰 Total do mês: R$ ${total.toFixed(
        2
      )}`;

      twiml.message(texto);
      return res.type("text/xml").send(twiml.toString());
    }
  });

  app.listen(3000, () => {
    console.log("🤖 Bot rodando em http://localhost:3000");
  });
})();
