# 🃏 Gringo — Jogo Multiplayer Online

Jogo de cartas multijogador em tempo real com WebSockets.

---

## 🚀 Como fazer deploy no Railway (passo a passo)

### 1. Instalar o Git (se não tiveres)
- Windows: https://git-scm.com/download/win → instala com as opções padrão
- Mac: abre o Terminal e corre `git --version` (instala automaticamente)

### 2. Criar conta no GitHub (gratuito)
- Vai a https://github.com e cria uma conta

### 3. Criar um repositório no GitHub
1. Vai a https://github.com/new
2. Nome: `gringo-game`
3. Mantém **Private** ou **Public** (tanto faz)
4. Clica em **Create repository**

### 4. Fazer upload do código
Abre o terminal/linha de comandos na pasta `gringo-game` e corre:

```bash
git init
git add .
git commit -m "Gringo game inicial"
git branch -M main
git remote add origin https://github.com/O_TEU_UTILIZADOR/gringo-game.git
git push -u origin main
```
(Substitui `O_TEU_UTILIZADOR` pelo teu utilizador do GitHub)

### 5. Deploy no Railway
1. Vai a https://railway.app e clica em **Login with GitHub**
2. Clica em **New Project**
3. Escolhe **Deploy from GitHub repo**
4. Seleciona o repositório `gringo-game`
5. Railway deteta automaticamente que é Node.js e faz o deploy!
6. Clica em **Settings → Networking → Generate Domain**
7. Tens o teu link público! Ex: `gringo-game-production.up.railway.app`

---

## 🎮 Como jogar
1. Abre o link no browser (funciona em telemóvel e PC)
2. Insere o teu nome
3. Clica **Criar Sala** — aparece um código de 5 letras
4. Partilha esse código com os outros jogadores
5. Quando todos entrarem, o anfitrião clica **Começar Jogo**

---

## 📁 Estrutura do projeto
```
gringo-game/
├── server.js          # Servidor Node.js + WebSockets (lógica do jogo)
├── public/
│   └── index.html     # Frontend completo (HTML + CSS + JS)
├── package.json       # Dependências
├── railway.toml       # Configuração Railway
└── .gitignore
```

---

## 🔧 Testar localmente (opcional)
```bash
npm install
npm start
# Abre http://localhost:3000
```

---

## 📱 Android (próxima fase)
Para converter para Android, usa **Capacitor**:
```bash
npm install @capacitor/core @capacitor/cli @capacitor/android
npx cap init
npx cap add android
npx cap sync
npx cap open android
```
