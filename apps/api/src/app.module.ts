import { ProfileController } from './profile.controller';
import { VisitingController } from './visiting.controller';
import { ScoringAdminController } from './scoring-admin.controller';
import { ScoringConfigService } from './scoring-config.service';
import { TrainingLifecycleService } from './training-lifecycle.service';
import { ScoringSummaryService } from './scoring-summary.service';
import { DeductionsService } from './deductions.service';
import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { AssetsController } from './assets.controller';
import { AssetDisplayController } from './asset-display.controller';
import { AssetBorrowPolicyController } from './asset-borrow-policy.controller';
import { AssetBorrowSpecialAccessController } from './asset-borrow-special-access.controller';
import { AssetBorrowPolicyService } from './asset-borrow-policy.service';
import { AdminController } from './admin.controller';
import { AttendanceController } from './attendance.controller';
import { AttendanceAutomationController } from './attendance-automation.controller';
import { CompetitionGroupsController } from './competition-groups.controller';
import { AppAuthGuard, AuthController, AuthService } from './auth';
import { DashboardController } from './dashboard.controller';
import { DatabaseService } from './database.service';
import { HealthController } from './health.controller';
import { LeavesController } from './leaves.controller';
import { LeaveHistoryController } from './leave-history.controller';
import { MembersController } from './members.controller';
import { ReportsController } from './reports.controller';
import { MemberReportsController } from './member-reports.controller';
import { ScoringController } from './scoring.controller';
import { SemestersController } from './semesters.controller';
import { AuthorizationService } from './authorization';
import { OrganizationController } from './organization.controller';
import { SquadsController } from './squads.controller';
import { SquadMembershipsController } from './squad-memberships.controller';
import { SquadInsightsController } from './squad-insights.controller';
import { SemesterTransitionsController } from './semester-transitions.controller';
import { InboxController } from './inbox.controller';
import { TutorialController } from './tutorial.controller';
import { RegistrationController, RegistrationAdminController } from './registration.controller';
import { RegistrationService } from './registration.service';
import { jwtSecret } from './deployment-config';
import { TeamNotificationsController } from './team-notifications.controller';
import { TeamNotificationsService } from './team-notifications.service';
import { MailDeliveryService } from './mail-delivery.service';
import { TrainingScheduleController } from './training-schedule.controller';
import { DeveloperController } from './developer.controller';
import { LoginAppearancePublicController, LoginAppearanceDeveloperController } from './login-appearance.controller';
import { LoginAppearanceService } from './login-appearance.service';
import { SeasonalEffectsPublicController, SeasonalEffectsDeveloperController } from './seasonal-effects.controller';
import { SeasonalEffectsService } from './seasonal-effects.service';
import { ChristmasDecorDeveloperController, ChristmasDecorPublicController } from './christmas-decor.controller';
import { ChristmasDecorService } from './christmas-decor.service';
import { OrganizationCatalogPublicController, OrganizationCatalogController, OrganizationSchemaDeveloperController } from './organization-catalog.controller';
import { OrganizationCatalogService } from './organization-catalog.service';
import { OrganizationAccessService } from './organization-access';
import { OrganizationAppointmentsController } from './organization-appointments.controller';
import { CalendarController } from './calendar.controller';
import { ParticipationStatisticsController } from './participation-statistics.controller';

@Module({
  imports: [
    JwtModule.register({
      global: true,
      secret: jwtSecret(),
      signOptions: { expiresIn: '12h' },
    }),
  ],
  controllers: [
    CalendarController,
    ParticipationStatisticsController,
    TrainingScheduleController,
    DeveloperController,
    LoginAppearancePublicController,
    LoginAppearanceDeveloperController,
    SeasonalEffectsPublicController,
    SeasonalEffectsDeveloperController,
    ChristmasDecorPublicController,
    ChristmasDecorDeveloperController,
    OrganizationCatalogPublicController,
    OrganizationCatalogController,
    OrganizationSchemaDeveloperController,
    OrganizationAppointmentsController,
    TeamNotificationsController,
    VisitingController,
    ProfileController,
    ScoringAdminController,
    AuthController,
    AdminController,
    HealthController,
    DashboardController,
    LeavesController,
    LeaveHistoryController,
    AssetsController,
    AssetDisplayController,
    AssetBorrowPolicyController,
    AssetBorrowSpecialAccessController,
    MembersController,
    AttendanceController,
    AttendanceAutomationController,
    CompetitionGroupsController,
    ScoringController,
    SemestersController,
    ReportsController,
    MemberReportsController,
    OrganizationController,
    SquadsController,
    SquadMembershipsController,
    SquadInsightsController,
    SemesterTransitionsController,
    InboxController,
    TutorialController,
    RegistrationController,
    RegistrationAdminController,
  ],
  providers: [OrganizationCatalogService, OrganizationAccessService, SeasonalEffectsService, ChristmasDecorService, LoginAppearanceService, TeamNotificationsService, MailDeliveryService, ScoringConfigService, ScoringSummaryService, DeductionsService, DatabaseService, AuthorizationService, AuthService, AppAuthGuard, RegistrationService, TrainingLifecycleService, AssetBorrowPolicyService],
})
export class AppModule {}
