#!/usr/bin/env bash
# =============================================================================
# setup-vm.sh — prepara uma VM Linux (Debian/Ubuntu) para a Evolution API.
# Pensado para e2-micro (1 GB RAM) do GCP Always Free.
#
# 1) Criar a VM (na sua máquina, com gcloud autenticado no projeto):
#
#    gcloud compute instances create evolution-api \
#      --project=yagu-106 \
#      --zone=us-west1-b \
#      --machine-type=e2-micro \
#      --image-family=debian-12 --image-project=debian-cloud \
#      --boot-disk-size=30GB --boot-disk-type=pd-standard \
#      --tags=evolution-api
#
#    gcloud compute firewall-rules create allow-evolution \
#      --project=yagu-106 --allow=tcp:8080 --target-tags=evolution-api
#
# 2) Copiar para a VM e executar:
#
#    gcloud compute scp --zone=us-west1-b --project=yagu-106 -r evolution/ evolution-api:~/
#    gcloud compute ssh --zone=us-west1-b --project=yagu-106 evolution-api \
#      --command="cd ~/evolution && bash setup-vm.sh"
#
# 3) Editar ~/evolution/.env (cp .env.example .env) e subir:
#      cd ~/evolution && docker compose up -d
# =============================================================================
set -euo pipefail

echo "==> Ativando 2GB de swap (e2-micro tem 1GB RAM)..."
if ! swapon --show | grep -q swapfile; then
  sudo fallocate -l 2G /swapfile
  sudo chmod 600 /swapfile
  sudo mkswap /swapfile
  sudo swapon /swapfile
  grep -q '/swapfile' /etc/fstab || echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab
fi

echo "==> Instalando Docker..."
if ! command -v docker >/dev/null 2>&1; then
  curl -fsSL https://get.docker.com | sudo sh
  sudo usermod -aG docker "$USER" || true
fi

echo "==> Pronto. Agora:"
echo "    cd ~/evolution && cp .env.example .env && nano .env"
echo "    cd ~/evolution && sudo docker compose up -d"
