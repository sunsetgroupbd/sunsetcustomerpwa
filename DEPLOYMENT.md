# Sunset Customer Platform - VPS Docker & Vercel Deployment Guide

This guide covers deploying the **FastAPI Backend on a VPS using Docker & Docker Compose** and connecting it with the **Next.js Frontend on Vercel**.

---

## 1. Architecture Overview
- **Backend (VPS):** FastAPI + PostgreSQL running in isolated Docker containers via `docker-compose.yml`.
- **Frontend (Vercel):** Next.js App connecting to `https://api.yourdomain.com/api/v1`.
- **CORS:** Configured with `allow_origin_regex` to automatically permit all `https://*.vercel.app` preview/production domains as well as your custom domain.

---

## 2. Deploying Backend on VPS (Docker)

### Step 1: Install Docker & Docker Compose on VPS (Ubuntu/Debian)
```bash
sudo apt update && sudo apt upgrade -y
sudo apt install -y curl git ufw

# Install Docker
curl -fsSL https://get.docker.com | sh
sudo systemctl enable docker
sudo systemctl start docker

# Verify Docker compose
docker compose version
```

### Step 2: Clone Repository on VPS
```bash
git clone https://github.com/sunsetgroupbd/sunsetcustomerpwa.git
cd sunsetcustomerpwa/backend
```

### Step 3: Configure Environment Variables
Copy the production environment template:
```bash
cp .env.production.example .env
nano .env
```
Update the following values in `.env`:
- `SECRET_KEY`: Generate a random key with `openssl rand -hex 32`
- `JWT_SECRET_KEY`: Generate a random key with `openssl rand -hex 32`
- `POSTGRES_PASSWORD`: Set a strong password
- `CORS_ORIGINS`: Add your Vercel URL (e.g. `["https://sunsetcustomer.vercel.app"]`)

### Step 4: Build and Start Containers
```bash
docker compose up -d --build
```
Check running containers:
```bash
docker compose ps
docker compose logs -f backend
```

---

## 3. Setup Nginx Reverse Proxy & SSL (HTTPS) on VPS

To securely expose the custom backend port (8085) on `https://api.yourdomain.com`:

```bash
sudo apt install -y nginx certbot python3-certbot-nginx
```

Create Nginx site configuration:
```bash
sudo nano /etc/nginx/sites-available/portalapi.sunsetgroupbd.com
```

Paste configuration:
```nginx
server {
    server_name portalapi.sunsetgroupbd.com;

    client_max_body_size 25M;

    location / {
        proxy_pass http://127.0.0.1:8085;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

Enable and activate SSL:
```bash
sudo ln -s /etc/nginx/sites-available/portalapi.sunsetgroupbd.com /etc/nginx/sites-enabled/
sudo nginx -t
sudo systemctl reload nginx

# Issue free SSL Certificate
sudo certbot --nginx -d portalapi.sunsetgroupbd.com
```

---

## 4. Deploying Frontend on Vercel

1. Go to [vercel.com](https://vercel.com) and click **"Add New Project"**.
2. Select repository: `sunsetcustomerpwa`.
3. In **Root Directory**, click edit and select: `frontend`.
4. In **Environment Variables**, add:
   - **Key:** `NEXT_PUBLIC_API_URL`
   - **Value:** `https://portalapi.sunsetgroupbd.com/api/v1`
5. Click **Deploy**.
6. In Vercel Project Settings -> **Domains**:
   - Add Custom Domain: `portal.sunsetgroupbd.com`
   - Add CNAME record in your DNS (e.g. Cloudflare / cPanel DNS) pointing `portal` to `cname.vercel-dns.com`.

---

## 5. Maintenance & Updates on VPS

Whenever you push new changes to GitHub:
```bash
cd ~/sunsetcustomerpwa
git pull origin main
cd backend
docker compose up -d --build
```
