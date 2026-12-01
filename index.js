require('dotenv').config();

const express = require('express');
const { createClient } = require('@supabase/supabase-js');

const app = express();
const PORT = process.env.PORT || 3000;

// Nenhuma chave escrita no codigo: so os nomes das variaveis de ambiente.
const db =
  process.env.SUPABASE_URL && process.env.SUPABASE_KEY
    ? createClient(process.env.SUPABASE_URL, process.env.SUPABASE_KEY)
    : null;

app.use(express.json());

// CORS sem biblioteca extra: libera o app Next a chamar do navegador.
app.use((req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  return next();
});

// --- validacoes reutilizaveis -------------------------------------------

function ehInteiroPositivo(valor) {
  if (valor === null || valor === undefined || valor === '' || typeof valor === 'boolean') {
    return false;
  }
  const numero = Number(valor);
  return Number.isInteger(numero) && numero > 0;
}

function ehValorPositivo(valor) {
  if (valor === null || valor === undefined || valor === '' || typeof valor === 'boolean') {
    return false;
  }
  const numero = Number(valor);
  return Number.isFinite(numero) && numero > 0;
}

// Aceita apenas YYYY-MM-DD com mes 01-12 e dia existente no calendario.
function ehDataValida(texto) {
  if (typeof texto !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(texto)) return false;
  const [ano, mes, dia] = texto.split('-').map(Number);
  if (mes < 1 || mes > 12) return false;
  const data = new Date(Date.UTC(ano, mes - 1, dia));
  return (
    data.getUTCFullYear() === ano &&
    data.getUTCMonth() === mes - 1 &&
    data.getUTCDate() === dia
  );
}

// Aceita apenas YYYY-MM com mes 01-12.
function ehMesValido(texto) {
  if (typeof texto !== 'string' || !/^\d{4}-\d{2}$/.test(texto)) return false;
  const mes = Number(texto.slice(5, 7));
  return mes >= 1 && mes <= 12;
}

function ultimoDiaDoMes(ano, mes) {
  return new Date(Date.UTC(ano, mes, 0)).getUTCDate();
}

// Erro do banco vira 500 com mensagem propria; o detalhe fica no log do servidor.
function responderErroBanco(res, contexto, error) {
  console.error(`[erro:${contexto}]`, error && (error.message || error));
  return res.status(500).json({ erro: 'erro_interno' });
}

app.get('/health', (req, res) => {
  res.status(200).json({ servico: 'financas-claudia', versao: '1.0.0' });
});

app.get('/status', (req, res) => {
  res.status(200).json({
    servico: 'financas-claudia',
    versao: '1.0.0',
    agora: new Date().toISOString(),
  });
});

app.post('/lancamentos', async (req, res) => {
  const {
    usuario_id,
    conta_id,
    categoria_id,
    tipo,
    valor,
    data_lancamento,
    descricao,
  } = req.body || {};

  const camposInvalidos = [];

  if (!ehInteiroPositivo(usuario_id)) camposInvalidos.push('usuario_id');
  if (!ehInteiroPositivo(conta_id)) camposInvalidos.push('conta_id');
  if (!ehInteiroPositivo(categoria_id)) camposInvalidos.push('categoria_id');
  if (tipo !== 'entrada' && tipo !== 'saida') camposInvalidos.push('tipo');
  if (!ehValorPositivo(valor)) camposInvalidos.push('valor');
  if (!ehDataValida(data_lancamento)) camposInvalidos.push('data_lancamento');
  if (typeof descricao !== 'string' || descricao.trim() === '') camposInvalidos.push('descricao');

  if (camposInvalidos.length > 0) {
    return res.status(400).json({ erro: 'campos_invalidos', campos: camposInvalidos });
  }

  if (!db) {
    return responderErroBanco(res, 'lancamentos:sem-conexao', 'Supabase nao configurado');
  }

  try {
    const { data, error } = await db
      .from('lancamentos')
      .insert({
        usuario_id: Number(usuario_id),
        conta_id: Number(conta_id),
        categoria_id: Number(categoria_id),
        tipo,
        valor: Number(valor),
        data_lancamento,
        descricao,
      })
      .select('lancamento_id')
      .single();

    if (error) {
      return responderErroBanco(res, 'lancamentos:insert', error);
    }

    return res.status(201).json({ criado: true, lancamento_id: data.lancamento_id });
  } catch (erro) {
    return responderErroBanco(res, 'lancamentos:excecao', erro);
  }
});

app.get('/transacoes', async (req, res) => {
  const { mes } = req.query;

  if (!ehMesValido(mes)) {
    return res.status(400).json({ erro: 'mes_invalido' });
  }

  if (!db) {
    return responderErroBanco(res, 'transacoes:sem-conexao', 'Supabase nao configurado');
  }

  const ano = Number(mes.slice(0, 4));
  const numeroMes = Number(mes.slice(5, 7));
  const inicio = `${mes}-01`;
  const fim = `${mes}-${String(ultimoDiaDoMes(ano, numeroMes)).padStart(2, '0')}`;

  try {
    const { data, error } = await db
      .from('lancamentos')
      .select('lancamento_id, tipo, valor, data_lancamento, descricao')
      .eq('usuario_id', 1)
      .gte('data_lancamento', inicio)
      .lte('data_lancamento', fim)
      .order('data_lancamento', { ascending: true });

    if (error) {
      return responderErroBanco(res, 'transacoes:select', error);
    }

    const lancamentos = (data || []).map((linha) => ({
      ...linha,
      valor: Number(linha.valor),
    }));

    const totais = { entrada: 0, saida: 0 };
    for (const linha of lancamentos) {
      if (linha.tipo === 'entrada' || linha.tipo === 'saida') {
        totais[linha.tipo] += linha.valor;
      }
    }

    return res.status(200).json({
      mes,
      usuario_id: 1,
      quantidade: lancamentos.length,
      totais: {
        entrada: Number(totais.entrada.toFixed(2)),
        saida: Number(totais.saida.toFixed(2)),
        saldo: Number((totais.entrada - totais.saida).toFixed(2)),
      },
      lancamentos,
    });
  } catch (erro) {
    return responderErroBanco(res, 'transacoes:excecao', erro);
  }
});

// Rota inexistente responde JSON, nao HTML do Express.
app.use((req, res) => {
  res.status(404).json({ erro: 'rota_nao_encontrada' });
});

// Qualquer erro nao tratado tambem responde JSON, sem vazar detalhe interno.
app.use((erro, req, res, next) => {
  console.error('[erro:nao-tratado]', erro && (erro.message || erro));
  if (res.headersSent) return next(erro);
  return res.status(500).json({ erro: 'erro_interno' });
});

app.listen(PORT, () => {
  console.log(`financas-claudia rodando na porta ${PORT}`);
});