-- One account per sign-in: linking and email sign-in rely on it to refuse a second owner. Hand-written because the auth schema is generated.
CREATE UNIQUE INDEX "account_provider_account_unique" ON "account" USING btree ("provider_id", "account_id");
