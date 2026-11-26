# 🎄 Bingo de Natal

Site de uma página só, sem rolagem: os convidados se inscrevem com **nome + ID** e recebem uma cartela de bingo. O organizador controla tudo por um **painel admin** (senha `888888`), com uma roleta que sorteia de **1 a 90**, uma bola a cada **4,3 segundos**.

## Arquivos

| Arquivo | Para que serve |
|---|---|
| `index.html` | Estrutura da página |
| `style.css` | Visual (blocos desfocados / vidro, neve, enfeites) |
| `app.js` | Lógica: inscrição, cartela, roleta, admin, tempo real |
| `config.js` | **Onde você cola a URL e a chave do Supabase** |
| `supabase.sql` | Cria as tabelas, as regras de segurança e as funções no Supabase |

---

## 1) Supabase (banco de dados)

1. Crie um projeto em <https://supabase.com>.
2. Abra **SQL Editor → New query**, cole todo o conteúdo de `supabase.sql` e clique em **Run**.
3. Vá em **Project Settings → API** (ou **Data API**) e copie:
   - **Project URL** (ex.: `https://abcdxyz.supabase.co`)
   - a chave **anon public** (ou **publishable**)
4. Cole os dois no `config.js`:

```js
window.BINGO_CONFIG = {
  SUPABASE_URL: 'https://abcdxyz.supabase.co',
  SUPABASE_ANON_KEY: 'eyJhbGciOi...',
  EVENT_NAME: 'Festa de Natal 2026'
};
```

> A chave anon/publishable foi feita para ficar pública no site. A segurança está no banco: ninguém consegue gravar direto nas tabelas, e a senha do admin é conferida **dentro do Supabase** (ela não aparece no código do site).

**Para trocar a senha:** no `supabase.sql`, mude `'888888'` na função `_admin_ok` e rode o arquivo de novo.

## 2) GitHub Pages (publicar)

1. Crie um repositório novo no GitHub (pode ser público).
2. Envie os 5 arquivos para a raiz do repositório (**Add file → Upload files**).
3. Vá em **Settings → Pages → Build and deployment → Source: Deploy from a branch**, escolha `main` e a pasta `/ (root)`, e salve.
4. Em 1 ou 2 minutos o site fica no ar em `https://SEU-USUARIO.github.io/NOME-DO-REPO/`.

## 3) Testar antes (sem Supabase)

Com o `config.js` vazio, o site roda em **modo demonstração**: tudo fica salvo só no seu navegador. Abra duas abas, uma como jogador e outra como admin, e elas se sincronizam entre si.

---

## Como funciona

### Jogador
- Digita **nome + ID** e recebe uma cartela **5×5 com 24 números** e o centro bloqueado (★).
- As colunas formam **N A T A L**: 1–18 · 19–36 · 37–54 · 55–72 · 73–90.
- Os números sorteados são marcados sozinhos, em tempo real.
- O **modo que está valendo** aparece no bloco "Valendo agora" e também na própria cartela, com as casas do padrão contornadas em dourado (em Horizontal/Vertical, a linha mais perto de fechar).
- Ao completar o padrão aparece a tela **BINGO!**
- Se o jogador fechar o site ou trocar de celular, é só digitar o **mesmo nome e ID** para recuperar a mesma cartela. Se for um ID já usado por outro nome, o cadastro é recusado.

### Admin (botão ⚙ no topo, senha `888888`)
- **Roleta 1–90:** ▶ Iniciar / ⏸ Pausar (uma bola a cada 4,3 s), **＋1** para sortear só uma bola e **↺** para começar uma nova rodada.
- **Narrar números:** o navegador fala o número sorteado (bom para ligar numa caixa de som).
- **Pausar com ganhador:** quando alguém fecha o padrão, o sorteio pausa e aparece quem ganhou.
- **Modo da cartela:** Horizontal, Vertical, 4 Pontas, Letra A, Letra V. A troca aparece na hora para todos.
- **Painel 1–90** com todas as bolas já sorteadas.
- **Cartelas:** lista de quem está com cartela, com quantos números faltam para cada um; dá para buscar, conferir a cartela (👁) e remover alguém (✕).
- **Novas cartelas:** sorteia cartelas novas para todos. **Limpar inscritos:** apaga todo mundo.

> O sorteio automático roda no navegador do admin: deixe essa aba aberta (e só uma aba de admin) durante o bingo. No celular, o admin é dividido em abas: Roleta, Painel e Cartelas.
