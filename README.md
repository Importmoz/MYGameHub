# 🎮 Arcade Hub VPS — Servidor de Jogos com Catálogo

Servidor web leve em **Node.js puro (zero dependências externas)** para hospedar os teus jogos HTML5/WebGL na tua própria VPS, com um **painel de catálogo moderno**, pesquisa, filtros por género, favoritos, contador de partidas, modo ecrã inteiro e carregamento de novos jogos diretamente pelo navegador ou pela pasta `games/`.

Já vem pré-carregado com o **Asas de Aço 3D**!

---

## 📁 Estrutura

```text
game-hub-vps/
├── server.js                  # Servidor HTTP + API REST + compressão Gzip
├── package.json
├── public/index.html          # Painel de Catálogo + Reprodutor Ecrã Inteiro
├── games/
│   ├── catalog.json           # Metadados personalizados (título, género, capa, destaque)
│   └── asas-de-aco/index.html # Jogo Asas de Aço 3D pronto a jogar
├── data/                      # Estatísticas persistidas (stats.json)
├── Dockerfile
├── docker-compose.yml
└── deploy/
    ├── game-hub.service       # Serviço systemd (sem Docker)
    └── nginx.conf             # Proxy reverso Nginx (para domínio + HTTPS)
```

---

## 🚀 Como colocar na tua VPS

### 1. Enviar a pasta para a VPS
No teu computador (ou a partir da pasta onde guardares `game-hub-vps`), envia via `scp`:

```bash
scp -r game-hub-vps utilizador@IP_DA_TUA_VPS:/opt/game-hub-vps
```

---

### Opção A — Correr com Docker (Recomendado — 1 comando)

Na VPS:

```bash
cd /opt/game-hub-vps
ADMIN_PIN="meu-pin-secreto" PORT=3000 docker compose up -d --build
```

Abre no navegador: `http://IP_DA_TUA_VPS:3000`

---

### Opção B — Correr diretamente com Node.js + systemd (Sem Docker)

Na VPS (Ubuntu/Debian com Node.js 18+):

```bash
cd /opt/game-hub-vps

# Testar manualmente primeiro:
PORT=3000 ADMIN_PIN="meu-pin-secreto" node server.js
```

Para ficar sempre ativo em segundo plano (mesmo depois de reiniciar a VPS):

```bash
# Edite User= e ADMIN_PIN= em deploy/game-hub.service antes de copiar
sudo cp /opt/game-hub-vps/deploy/game-hub.service /etc/systemd/system/game-hub.service
sudo systemctl daemon-reload
sudo systemctl enable --now game-hub
sudo systemctl status game-hub
```

Se tiveres firewall `ufw` ativo:

```bash
sudo ufw allow 3000/tcp
```

---

### Opção C — Usar domínio próprio + HTTPS gratuito (Nginx + Certbot)

```bash
sudo apt update && sudo apt install -y nginx certbot python3-certbot-nginx
sudo cp /opt/game-hub-vps/deploy/nginx.conf /etc/nginx/sites-available/game-hub
# Edite server_name em /etc/nginx/sites-available/game-hub
sudo ln -s /etc/nginx/sites-available/game-hub /etc/nginx/sites-enabled/
sudo nginx -t && sudo systemctl reload nginx
sudo certbot --nginx -d jogos.seudominio.com
```

---

## ➕ Como adicionar novos jogos ao Catálogo

Tens **2 formas simples**:

1. **Pelo painel web**: clica em **`＋ Adicionar Jogo`**, arrasta um ficheiro `.html` (até 15 MB), preenche título/género/ícone e guarda (pede o `ADMIN_PIN` se estiver configurado).
2. **Pela pasta `games/` na VPS** (ideal para jogos com vários ficheiros: JS, imagens, sons, WebGL/Godot):
   - Copia o jogo para `games/meu-novo-jogo/index.html` (ou `games/meu-jogo.html`).
   - Clica no botão **`↻`** no painel — o servidor deteta-o automaticamente!
   - Opcionalmente, edita `games/catalog.json` para definir capa, ícone, género, descrição e tags.

---

## ⚙️ Variáveis de Ambiente

| Variável | Padrão | Descrição |
|---|---|---|
| `PORT` | `3000` | Porta HTTP do servidor |
| `HOST` | `0.0.0.0` | Interface de escuta |
| `ADMIN_PIN` | *(vazio)* | PIN obrigatório para enviar/apagar jogos via painel web |
