.PHONY: skills-verify
skills-verify: ## Validate manifest, frontmatter, tracked inventory, and the vmem tool contract
	node scripts/skills-bundle.mjs verify
	node scripts/npm-pack-json.mjs --self-test
	node scripts/check-vmem-tools.mjs
	node scripts/check-agents-size.mjs
	node scripts/check-agents-size.mjs --self-test
	node scripts/release-prepare.mjs --self-test
	node scripts/release-tag-check.mjs --self-test
	node scripts/release-tag-check.mjs --notes-self-test
	bash envs/default/scripts/check_active_env.sh

.PHONY: skills-eval
skills-eval: ## Run behavior evals in isolated temp workspaces (manual; needs an env credential, see evals/README.md)
	node evals/run.mjs $(EVAL_ARGS)

.PHONY: release-prepare
release-prepare: ## Prepare a versioned release for review
	node scripts/release-prepare.mjs "$(VERSION)"
