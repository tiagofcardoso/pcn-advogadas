"""
Script de Backup Automático e Redundante - PCN Advogadas
Exporta a base de dados do Neon PostgreSQL para ficheiros locais (.sql e .json).
Compatível com restauração imediata em qualquer servidor (PostgreSQL, Docker, Railway, Supabase).
"""

import os
import sys
import json
import argparse
from decimal import Decimal
from datetime import datetime
import psycopg
from psycopg.rows import dict_row

def load_local_env():
    """Tenta carregar variáveis de ficheiros .env locais se não estiverem no ambiente."""
    for env_path in [
        os.path.join(os.path.dirname(__file__), ".env.backup"),
        os.path.join(os.path.dirname(__file__), "..", ".env"),
        os.path.join(os.path.dirname(__file__), ".env"),
    ]:
        if os.path.isfile(env_path):
            with open(env_path, "r", encoding="utf-8") as f:
                for line in f:
                    line = line.strip()
                    if line and not line.startswith("#") and "=" in line:
                        k, v = line.split("=", 1)
                        k, v = k.strip(), v.strip().strip('"').strip("'")
                        if k not in os.environ:
                            os.environ[k] = v

load_local_env()

# Tabelas do sistema PCN Advogadas (em ordem respeitando integridade referencial de Foreign Keys)
TABLES = [
    "users",
    "task_types",
    "clients",
    "tasks",
    "events",
    "fee_notes",
    "fee_note_items",
    "task_time_sessions",
    "refresh_tokens",
    "task_redistribution_notices",
    "calendar_feed_configs",
    "audit_logs",
]

def format_sql_value(val):
    if val is None:
        return "NULL"
    if isinstance(val, bool):
        return "TRUE" if val else "FALSE"
    if isinstance(val, (int, float)):
        return str(val)
    if isinstance(val, Decimal):
        return str(val)
    if isinstance(val, datetime):
        return f"'{val.isoformat()}'"
    # Escapar plicas simples para SQL (' -> '')
    s = str(val).replace("'", "''")
    return f"'{s}'"

def run_backup(db_url: str | None = None, output_dir: str | None = None):
    # 1. Resolver URL de conexão (prioridade: argumento CLI > env var)
    conn_url = db_url or os.getenv("DATABASE_URL")
    if not conn_url:
        print("[-] ERRO: DATABASE_URL não foi informada.", file=sys.stderr)
        print("    Defina a variável DATABASE_URL ou crie um arquivo .env.backup", file=sys.stderr)
        sys.exit(1)

    # 2. Resolver diretório de saída
    target_dir = output_dir or os.getenv("BACKUP_DIR") or os.path.join(os.path.expanduser("~"), "Backups", "PCN_Advogadas")
    os.makedirs(target_dir, exist_ok=True)

    timestamp = datetime.now().strftime("%Y%m%d_%H%M%S")
    backup_sql_path = os.path.join(target_dir, f"backup_pcn_{timestamp}.sql")
    backup_json_path = os.path.join(target_dir, f"backup_pcn_{timestamp}.json")

    print(f"[*] Iniciando backup do PCN Advogadas às {datetime.now().strftime('%d/%m/%Y %H:%M:%S')}...")
    print(f"[*] Destino local: {target_dir}")

    full_data = {}
    stats = {}

    try:
        with psycopg.connect(conn_url, row_factory=dict_row) as conn:
            with conn.cursor() as cur:
                with open(backup_sql_path, "w", encoding="utf-8") as sql_file:
                    sql_file.write("-- ========================================================\n")
                    sql_file.write("-- Backup Redundante PCN Advogadas\n")
                    sql_file.write(f"-- Data/Hora: {datetime.now().isoformat()}\n")
                    sql_file.write("-- Origem: PostgreSQL (Neon / Vercel Storage)\n")
                    sql_file.write("-- Compatibilidade: PostgreSQL 14+, Docker, Supabase, Railway\n")
                    sql_file.write("-- ========================================================\n\n")
                    sql_file.write("BEGIN;\n\n")

                    for table in TABLES:
                        cur.execute(f"SELECT * FROM {table}")
                        rows = cur.fetchall()
                        stats[table] = len(rows)

                        full_data[table] = []
                        if rows:
                            cols = list(rows[0].keys())
                            cols_str = ", ".join([f'"{c}"' for c in cols])
                            sql_file.write(f"-- Tabela: {table} ({len(rows)} registos)\n")

                            for r in rows:
                                row_dict = {}
                                for k, v in r.items():
                                    if isinstance(v, datetime):
                                        row_dict[k] = v.isoformat()
                                    elif isinstance(v, Decimal):
                                        row_dict[k] = float(v)
                                    else:
                                        row_dict[k] = v
                                full_data[table].append(row_dict)

                                vals_str = ", ".join([format_sql_value(r[c]) for c in cols])
                                sql_file.write(
                                    f"INSERT INTO {table} ({cols_str}) VALUES ({vals_str}) ON CONFLICT DO NOTHING;\n"
                                )
                            sql_file.write("\n")
                        else:
                            sql_file.write(f"-- Tabela: {table} (0 registos)\n\n")

                    sql_file.write("COMMIT;\n")

        # Gravar ficheiro JSON estruturado
        with open(backup_json_path, "w", encoding="utf-8") as jf:
            json.dump(full_data, jf, indent=2, ensure_ascii=False)

        sql_size_kb = os.path.getsize(backup_sql_path) / 1024
        json_size_kb = os.path.getsize(backup_json_path) / 1024

        print("\n[+] Backup concluído com 100% de sucesso!")
        print(f"    - SQL:  {backup_sql_path} ({sql_size_kb:.1f} KB)")
        print(f"    - JSON: {backup_json_path} ({json_size_kb:.1f} KB)")
        print("\n--- Estatísticas dos Registos Exportados ---")
        for table, count in stats.items():
            print(f"    - {table}: {count} linhas")

        return backup_sql_path, backup_json_path

    except Exception as e:
        print(f"[-] Erro ao executar o backup: {e}", file=sys.stderr)
        raise

if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Backup Redundante PCN Advogadas")
    parser.add_argument("--url", dest="db_url", help="DATABASE_URL do PostgreSQL", default=None)
    parser.add_argument("--out", dest="output_dir", help="Diretório de destino", default=None)
    args = parser.parse_args()

    run_backup(db_url=args.db_url, output_dir=args.output_dir)
