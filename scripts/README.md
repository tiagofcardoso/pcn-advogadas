# 🛡️ Sistema de Backup Redundante & Disaster Recovery — PCN Advogadas

Este módulo implementa uma rotina independente de extração e salvaguarda fria de todos os dados da plataforma **PCN Advogadas** hospedada no **Neon PostgreSQL (Vercel Storage)**.

---

## 📌 O que o Script (`backup_neon.py`) faz? (Passo a Passo)

1. **Leitura Segura de Credenciais**:
   - Lê a variável `DATABASE_URL` do ambiente do sistema operacional, dos argumentos da linha de comando (`--url`) ou do arquivo de configuração local `.env.backup`.
   - Nenhuma credencial é exposta no código-fonte ou no histórico do Git.

2. **Conexão Segura com o PostgreSQL**:
   - Conecta-se via TLS/SSL (`sslmode=require`) ao cluster PostgreSQL da Neon na AWS.

3. **Extração com Integridade Referencial**:
   - Percorre todas as tabelas oficiais do sistema na ordem exata de dependência de chaves estrangeiras (*Foreign Keys*):
     1. `users` (Utilizadores e advogadas)
     2. `task_types` (Categorias e taxas horárias)
     3. `clients` (Clientes forenses)
     4. `tasks` (Tarefas e processos Kanban)
     5. `events` (Prazos judiciais e audiências)
     6. `fee_notes` (Notas de honorários)
     7. `fee_note_items` (Itens faturados)
     8. `task_time_sessions` (Sessões de cronómetro)
     9. `refresh_tokens` (Tokens de autenticação)
     10. `task_redistribution_notices` (Avisos de redistribuição)
     11. `calendar_feed_configs` (Sincronização iCal)
     12. `audit_logs` (Histórico de auditoria)

4. **Geração Dupla de Ficheiros de Salvaguarda**:
   - **Formato `.sql`** (`backup_pcn_YYYYMMDD_HHMMSS.sql`):
     - Contém instruções DML (`INSERT INTO ... ON CONFLICT DO NOTHING`) envolvidas em transação atómica (`BEGIN; ... COMMIT;`).
     - Compatível com qualquer servidor PostgreSQL (Postgres 14+, Docker, Supabase, Railway, RDS, etc.).
   - **Formato `.json`** (`backup_pcn_YYYYMMDD_HHMMSS.json`):
     - Estrutura de dados aberta, legível por humanos e facilmente importável em ferramentas de BI, planilhas ou migrações NoSQL.

---

## 💻 Como Configurar e Executar

### 1. Instalar Dependências (Apenas Python)
```bash
pip install psycopg "pwdlib[argon2]"
```

### 2. Configurar o Ficheiro `.env.backup`
Copie o modelo de exemplo:
```bash
cp .env.backup.example .env.backup
```
Edite o arquivo `.env.backup` com a sua string de conexão:
```env
DATABASE_URL=postgresql://neondb_owner:SUA_SENHA@ep-bitter-boat-bb5zdlnc-pooler.c-15.us-east-1.aws.neon.tech/neondb?sslmode=require
BACKUP_DIR=C:\Users\tiago\Backups\PCN_Advogadas
```

### 3. Execução Manual
No terminal:
```bash
python backup_neon.py
```
Ou passando parâmetros diretamente:
```bash
python backup_neon.py --url "postgresql://..." --out "/caminho/para/backups"
```

No Windows, basta dar um duplo clique no arquivo:
`Fazer_Backup_Agora.bat`

---

## ⏰ Agendamento Automático (Máquina Externa / Servidor)

### Opção A: No Windows (Agendador de Tarefas / Task Scheduler)
1. Abra o **Agendador de Tarefas** (`taskschd.msc`).
2. Clique em **Criar Tarefa Básica**.
3. Nome: `PCN_Advogadas_Backup_Semanal`.
4. Disparador: **Semanalmente** (ex: todos os domingos às 03:00).
5. Ação: **Iniciar um programa**:
   - Programa/script: `python.exe`
   - Argumentos: `"C:\caminho\scripts\backup_neon.py"`
   - Iniciar em: `"C:\caminho\scripts"`

### Opção B: No Linux / Servidor Externo (Cron)
Edite a crontab (`crontab -e`):
```cron
# Executa todos os domingos às 03:00 da manhã
0 3 * * 0 /usr/bin/python3 /opt/pcn-backup/backup_neon.py >> /var/log/pcn_backup.log 2>&1
```

---

## 🚨 Procedimento de Recuperação de Desastres (Disaster Recovery)

Se o provedor da nuvem (Vercel/Neon) sofrer uma falha crítica ou indisponibilidade total:

1. **Crie uma nova base de dados PostgreSQL** em qualquer provedor alternativo (Supabase, Railway, AWS RDS, ou Docker local):
   ```bash
   docker run --name pcn-postgres -e POSTGRES_PASSWORD=senha -p 5432:5432 -d postgres:16
   ```
2. **Execute as migrações ou crie as tabelas**:
   - O backend cria automaticamente as tabelas na inicialização via SQLAlchemy/Alembic.
3. **Restaure o ficheiro de backup**:
   ```bash
   psql -h <host> -U <usuario> -d <banco> -f backup_pcn_YYYYMMDD_HHMMSS.sql
   ```
4. **Atualize a `DATABASE_URL` no backend**:
   - Atualize a variável no servidor onde o backend roda.
5. **O escritório volta a operar em menos de 5 minutos com integridade total.**
