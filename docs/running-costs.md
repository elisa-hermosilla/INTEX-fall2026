# Running costs

**DRAFT – team to review**

December 1, 2026

Every paid service the system needs, with a monthly estimate. **The figures below are rough planning estimates, not confirmed prices.** The team must check each one in the AWS Pricing Calculator for the chosen region and instance sizes before presenting them.

## Assumptions

- Region: `[TBD: AWS region]`.
- Low traffic: a few thousand public page views a month, about 10 staff, about 100 field staff syncing small entries.
- Two small application instances at most, behind one load balancer, across two Availability Zones. Minimum capacity may be set to one instance.
- One small PostgreSQL database instance, single-AZ. `[TBD: confirm instance class, storage size and whether Multi-AZ is wanted]`
- Under 20 GB of photos and documents in the first year. Photos are compressed to about 200–300 KB each.
- A few hundred emails a month.
- On-demand pricing, no reserved instances or savings plans, no free-tier credits.

## Monthly estimate

| Service | What it is for | Estimate per month | Status |
| --- | --- | --- | --- |
| Elastic Beanstalk | Runs the app. No charge itself; you pay for what it creates. | $0 | — |
| EC2 instances (1–2 small) | The app servers | $8–$35 | `[TBD: confirm instance type and price]` |
| Application Load Balancer | HTTPS, health checks, two zones | $17–$25 | `[TBD: confirm]` |
| RDS PostgreSQL (1 small instance + storage + backups) | The database | $15–$35 | `[TBD: confirm instance class and price]` |
| S3 | Photos and documents | $1–$2 | `[TBD: confirm]` |
| SES | Sign-in codes, auto-replies, notifications, donor newsletters | under $1 | `[TBD: confirm]` |
| Route 53 hosted zone | DNS for the custom domain | about $1 | `[TBD: confirm]` |
| Secrets Manager | Stores the database credentials | about $1 per secret | `[TBD: number of secrets]` |
| Data transfer and logs | Outbound traffic, CloudWatch logs | $1–$5 | `[TBD: confirm]` |
| NAT Gateway, if the VPC design uses one | Lets private subnets reach the internet | $0 or about $35 | `[TBD: is a NAT Gateway used? It is often the largest single line]` |
| ACM certificate | HTTPS certificate | $0 | Free with the load balancer |
| Domain registration | The site's name | $1–$2 (about $12–$20 a year) | `[TBD: domain and registrar]` |
| Claude API | AI triage, draft replies, donor newsletters | under $1; budget $5 | See `docs/ai-services.md` |
| Map tiles (OpenStreetMap) | Impact map background | $0 | Free under the OSM tile usage policy at low volume. `[TBD: confirm policy fits; add attribution]` |
| Exchange-rate API | SBD to USD rate, one call a day | $0 | Free tier |

**Estimated total: about $45 to $110 a month without a NAT Gateway, or about $80 to $145 with one.** `[TBD: replace with the AWS Pricing Calculator total and attach the calculator link]`

`[TBD: the budget SR&C has set, and whether this total fits within it]`

## Ways to lower the cost

- Run one application instance at quiet times. The environment still supports two zones as it scales.
- Avoid a NAT Gateway if the design allows it.
- Buy a one-year reserved instance or savings plan for the database and app server once the sizes are settled.
- Keep photo compression on. It is what keeps storage and data transfer small.

## Not a running cost

- **Supabase** is used for development and testing only. Production uses RDS. `[TBD: confirm the Supabase project is on the free plan and will be deleted or handed over]`
- **GitHub** repository. `[TBD: free plan; who owns the repository after handoff]`

## Ownership

SR&C should own every account and the domain, with the team added as users during the project and removed at handoff.

| Account | Owner today | Owner after handoff |
| --- | --- | --- |
| AWS account | `[TBD]` | SR&C `[TBD: named person]` |
| Domain registrar | `[TBD]` | SR&C `[TBD]` |
| Claude Console | `[TBD]` | SR&C `[TBD]` |
| GitHub repository | `[TBD]` | SR&C `[TBD]` |
| Email sending domain (SES) | `[TBD]` | SR&C `[TBD]` |
