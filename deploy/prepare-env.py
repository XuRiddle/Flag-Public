"""Generate server-only deployment settings without displaying any secret."""
import argparse
import datetime as dt
import ipaddress
import os
from pathlib import Path
import re
import secrets
from urllib.parse import urlsplit


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--site', required=True, help='https://domain or http://IP for temporary verification')
    parser.add_argument('--admin-username', required=True)
    parser.add_argument('--admin-name', default='系统管理员')
    parser.add_argument('--semester-name', required=True)
    parser.add_argument('--semester-start', required=True)
    parser.add_argument('--semester-end', required=True)
    parser.add_argument('--public', action='store_true', help='Bind ports to all interfaces after checking the server')
    parser.add_argument('--image-tag', default='local', help='Tag of the verified release images')
    args = parser.parse_args()
    if not re.fullmatch(r'[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}', args.image_tag):
        parser.error('Invalid Docker image tag')
    site = urlsplit(args.site)
    if (site.scheme not in ('http', 'https') or not site.hostname or site.username or site.password
            or site.path or site.query or site.fragment or site.port
            or not re.fullmatch(r'[A-Za-z0-9.-]+', site.hostname)):
        parser.error('--site must be an HTTP(S) origin without a port, trailing slash, or path')
    try:
        ipaddress.ip_address(site.hostname)
        if site.scheme == 'https':
            parser.error('Use a domain for this automatic HTTPS setup; use http://IP for temporary verification')
    except ValueError:
        pass
    if not re.fullmatch(r'[A-Za-z0-9_.-]{6,50}', args.admin_username):
        parser.error('Admin username must contain 6-50 letters, digits, _, . or -')
    if args.admin_username.lower() in {
        'member001', 'leader001', 'admin001', 'reserve001', 'captain001', 'saber001',
        'logistics001', 'logisticslead001', 'publicity001', 'command001', 'visitor001', 'developer001',
    }:
        parser.error('Use a new administrator username, not a demo account')
    for value in (args.admin_name, args.semester_name):
        if not value.strip() or len(value) > 80 or any(c in value for c in "\r\n'$\\"):
            parser.error('Names must contain 1-80 characters and no quotes, dollar signs, backslashes or line breaks')
    try:
        start = dt.date.fromisoformat(args.semester_start)
        end = dt.date.fromisoformat(args.semester_end)
        if end < start:
            raise ValueError('end before start')
    except ValueError:
        parser.error('Semester dates must be valid YYYY-MM-DD values with end >= start')

    settings = {
        'COMPOSE_PROJECT_NAME': 'flag-production', 'APP_IMAGE_TAG': args.image_tag,
        'DB_VOLUME_NAME': 'flag-production-postgres', 'POSTGRES_DB': 'flag_guard', 'POSTGRES_USER': 'flag_guard',
        'POSTGRES_PASSWORD': secrets.token_hex(32), 'JWT_SECRET': secrets.token_hex(48),
        'SITE_ADDRESS': args.site, 'WEB_ORIGIN': args.site,
        'BIND_IP': '0.0.0.0' if args.public else '127.0.0.1', 'HTTP_PORT': '80', 'HTTPS_PORT': '443',
        'BOOTSTRAP_ADMIN_USERNAME': args.admin_username, 'BOOTSTRAP_ADMIN_PASSWORD': 'Aa9' + secrets.token_hex(16),
        'BOOTSTRAP_ADMIN_NAME': f"'{args.admin_name.strip()}'", 'BOOTSTRAP_SEMESTER_NAME': f"'{args.semester_name.strip()}'",
        'BOOTSTRAP_SEMESTER_START': start.isoformat(), 'BOOTSTRAP_SEMESTER_END': end.isoformat(),
    }
    output = Path(__file__).resolve().with_name('.env.production')
    os.umask(0o077)
    try:
        with output.open('x', encoding='utf-8', newline='\n') as handle:
            handle.write('# Server-only credentials. Do not upload to Git or paste into chat.\n')
            handle.writelines(f'{key}={value}\n' for key, value in settings.items())
        output.chmod(0o600)
    except FileExistsError:
        parser.error('.env.production already exists; refusing to overwrite credentials')
    print(f'Created {output}; secrets were not printed. Review the semester and site settings before starting.')
    print('Read the initial administrator password privately in this file, then change it at first login.')


if __name__ == '__main__':
    main()
