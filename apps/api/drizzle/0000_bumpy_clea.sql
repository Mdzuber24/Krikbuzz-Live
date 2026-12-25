CREATE TYPE "public"."extra_type" AS ENUM('none', 'wide', 'noball', 'bye', 'legbye');--> statement-breakpoint
CREATE TYPE "public"."match_status" AS ENUM('live', 'completed');--> statement-breakpoint
CREATE TYPE "public"."prediction_bucket" AS ENUM('0-5', '6-10', '11+');--> statement-breakpoint
CREATE TYPE "public"."user_role" AS ENUM('fan', 'admin');--> statement-breakpoint
CREATE TABLE "balls" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"match_id" text NOT NULL,
	"cycle_id" integer NOT NULL,
	"seq" integer NOT NULL,
	"innings" integer NOT NULL,
	"over_num" integer NOT NULL,
	"legal_ball_in_over" integer NOT NULL,
	"is_legal" boolean NOT NULL,
	"runs_batter" integer DEFAULT 0 NOT NULL,
	"runs_extras" integer DEFAULT 0 NOT NULL,
	"extra_type" "extra_type" DEFAULT 'none' NOT NULL,
	"is_wicket" boolean DEFAULT false NOT NULL,
	"wicket_type" text,
	"striker" text NOT NULL,
	"non_striker" text NOT NULL,
	"bowler" text NOT NULL,
	"commentary" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "balls_match_id_seq_unique" UNIQUE("match_id","seq"),
	CONSTRAINT "balls_innings_check" CHECK ("balls"."innings" IN (1, 2)),
	CONSTRAINT "balls_legal_ball_in_over_check" CHECK ("balls"."legal_ball_in_over" BETWEEN 0 AND 6)
);
--> statement-breakpoint
CREATE TABLE "chat_messages" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"match_id" text NOT NULL,
	"user_id" uuid NOT NULL,
	"text" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "matches" (
	"id" text PRIMARY KEY NOT NULL,
	"team_a" text NOT NULL,
	"team_b" text NOT NULL,
	"overs_limit" integer DEFAULT 20 NOT NULL,
	"cycle_id" integer DEFAULT 1 NOT NULL,
	"status" "match_status" DEFAULT 'live' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "predictions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"match_id" text NOT NULL,
	"cycle_id" integer NOT NULL,
	"user_id" uuid NOT NULL,
	"innings" integer NOT NULL,
	"over_num" integer NOT NULL,
	"bucket" "prediction_bucket" NOT NULL,
	"points_awarded" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "predictions_match_cycle_user_innings_over_unique" UNIQUE("match_id","cycle_id","user_id","innings","over_num"),
	CONSTRAINT "predictions_innings_check" CHECK ("predictions"."innings" IN (1, 2))
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"email" text NOT NULL,
	"password_hash" text NOT NULL,
	"name" text NOT NULL,
	"role" "user_role" DEFAULT 'fan' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "users_email_unique" UNIQUE("email")
);
--> statement-breakpoint
ALTER TABLE "balls" ADD CONSTRAINT "balls_match_id_matches_id_fk" FOREIGN KEY ("match_id") REFERENCES "public"."matches"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_messages" ADD CONSTRAINT "chat_messages_match_id_matches_id_fk" FOREIGN KEY ("match_id") REFERENCES "public"."matches"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_messages" ADD CONSTRAINT "chat_messages_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "predictions" ADD CONSTRAINT "predictions_match_id_matches_id_fk" FOREIGN KEY ("match_id") REFERENCES "public"."matches"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "predictions" ADD CONSTRAINT "predictions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "balls_match_id_seq_idx" ON "balls" USING btree ("match_id","seq");