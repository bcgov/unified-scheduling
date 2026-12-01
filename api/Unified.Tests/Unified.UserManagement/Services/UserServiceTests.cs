using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using Unified.Common.Contracts;
using Unified.Common.Events;
using Unified.Common.Time;
using Unified.Db;
using Unified.Db.Models;
using Unified.Db.Models.Lookup;
using Unified.Db.Models.Training;
using Unified.Db.Models.UserManagement;
using Unified.Tests.TestHelpers;
using Unified.UserManagement.FeatureFlags;
using Unified.UserManagement.Models;
using Unified.UserManagement.Services;

namespace Unified.Tests.UserManagement.Services;

public class UserServiceTests : IAsyncLifetime
{
    private SqliteConnection _connection = null!;
    private UnifiedDbContext _dbContext = null!;
    private UserService _userService = null!;
    private readonly ITimeZoneService _timeZoneService = new TimeZoneService();
    private readonly RecordingEventDispatcher _eventDispatcher = new();

    public async ValueTask InitializeAsync()
    {
        _connection = new SqliteConnection("Data Source=:memory:");
        await _connection.OpenAsync(TestContext.Current.CancellationToken);

        var options = new DbContextOptionsBuilder<UnifiedDbContext>().UseSqlite(_connection).Options;

        _dbContext = new SqliteTestUnifiedDbContext(options);
        await _dbContext.Database.EnsureCreatedAsync(TestContext.Current.CancellationToken);

        _dbContext.Locations.AddRange(
            new Location
            {
                Id = 1,
                AgencyId = "LOC-001",
                Name = "Vancouver Court",
                Timezone = "America/Vancouver",
            },
            new Location
            {
                Id = 2,
                AgencyId = "LOC-002",
                Name = "Surrey Court",
                Timezone = "America/Vancouver",
            },
            new Location
            {
                Id = 5,
                AgencyId = "LOC-005",
                Name = "Kelowna Court",
                Timezone = "America/Vancouver",
            }
        );
        await _dbContext.SaveChangesAsync(TestContext.Current.CancellationToken);

        _userService = CreateUserService(userBadgeNumberEnabled: false);
    }

    private UserService CreateUserService(bool userBadgeNumberEnabled)
    {
        return new UserService(
            _dbContext,
            Options.Create(
                new UserManagementFeatureFlags
                {
                    Enabled = true,
                    UserBadgeNumber = new UserBadgeNumberFlags { Enabled = userBadgeNumberEnabled },
                }
            ),
            NullLogger<UserService>.Instance,
            _timeZoneService,
            _eventDispatcher
        );
    }

    public async ValueTask DisposeAsync()
    {
        await _dbContext.DisposeAsync();
        await _connection.DisposeAsync();
    }

    private async Task SeedTestData()
    {
        var users = new[]
        {
            new User
            {
                Id = Guid.NewGuid(),
                IdirName = "jsmith",
                IdirId = Guid.NewGuid(),
                IsEnabled = true,
                FirstName = "John",
                LastName = "Smith",
                Gender = Gender.Male,
                BadgeNumber = "BADGE-001",
                Email = "john.smith@example.com",
                HomeLocationId = 1,
                LastLogin = DateTimeOffset.UtcNow.AddDays(-1),
            },
            new User
            {
                Id = Guid.NewGuid(),
                IdirName = "jdoe",
                IdirId = Guid.NewGuid(),
                IsEnabled = true,
                FirstName = "Jane",
                LastName = "Doe",
                Gender = Gender.Female,
                BadgeNumber = "BADGE-002",
                Email = "jane.doe@example.com",
                HomeLocationId = 2,
                LastLogin = DateTimeOffset.UtcNow.AddDays(-2),
            },
            new User
            {
                Id = Guid.NewGuid(),
                IdirName = "bjones",
                IdirId = Guid.NewGuid(),
                IsEnabled = false,
                FirstName = "Bob",
                LastName = "Jones",
                Gender = Gender.Male,
                BadgeNumber = "BADGE-003",
                Email = "bob.jones@example.com",
                HomeLocationId = 1,
                LastLogin = DateTimeOffset.UtcNow.AddDays(-3),
            },
            new User
            {
                Id = Guid.NewGuid(),
                IdirName = "ajohnson",
                IdirId = Guid.NewGuid(),
                IsEnabled = true,
                FirstName = "Alice",
                LastName = "Johnson",
                Gender = Gender.Female,
                BadgeNumber = "BADGE-004",
                Email = "alice.johnson@example.com",
                HomeLocationId = null,
                LastLogin = DateTimeOffset.UtcNow.AddDays(-4),
            },
        };
        _dbContext.Users.AddRange(users);
        await _dbContext.SaveChangesAsync(TestContext.Current.CancellationToken);
    }

    [Fact]
    public async Task UserSearches_ReturnSameProfileFieldsAsGetById()
    {
        await SeedTestData();
        var paged = await _userService.GetPagedAsync(
            new PagedUserQueryParams { Search = "Smith", LocationId = [1] },
            TestContext.Current.CancellationToken
        );
        var unpaged = await _userService.GetAllAsync(
            new UserQueryParams { Search = "Smith", LocationId = 1 },
            TestContext.Current.CancellationToken
        );
        var pagedUser = Assert.Single(paged.Data);
        var unpagedUser = Assert.Single(unpaged);
        var profile = await _userService.GetByIdAsync(pagedUser.Id, TestContext.Current.CancellationToken);

        Assert.NotNull(profile);
        Assert.Equal("john.smith@example.com", profile.Email);
        Assert.NotNull(profile.IdirId);
        Assert.NotNull(profile.LastLogin);
        Assert.Equal(profile.Email, pagedUser.Email);
        Assert.Equal(profile.IdirId, pagedUser.IdirId);
        Assert.Equal(profile.Gender, pagedUser.Gender);
        Assert.Equal(profile.LastLogin, pagedUser.LastLogin);
        Assert.Equal(profile.Email, unpagedUser.Email);
        Assert.Equal(profile.IdirId, unpagedUser.IdirId);
        Assert.Equal(profile.Gender, unpagedUser.Gender);
        Assert.Equal(profile.LastLogin, unpagedUser.LastLogin);
    }

    [Fact]
    public async Task GetAllAsync_Should_Return_All_Users_When_No_QueryParams()
    {
        // Arrange
        await SeedTestData();

        // Act
        var result = await _userService.GetAllAsync(cancellationToken: TestContext.Current.CancellationToken);

        // Assert
        Assert.Equal(4, result.Count);
        Assert.Collection(
            result,
            user => Assert.Equal("Doe", user.LastName),
            user => Assert.Equal("Johnson", user.LastName),
            user => Assert.Equal("Jones", user.LastName),
            user => Assert.Equal("Smith", user.LastName)
        );
    }

    [Fact]
    public async Task GetPagedAsync_Should_Return_Requested_Page_By_LastName_When_Unranked()
    {
        // Arrange
        await SeedTestData();
        var queryParams = new PagedUserQueryParams { Page = 2, PageSize = 1 };

        // Act
        var result = await _userService.GetPagedAsync(queryParams, TestContext.Current.CancellationToken);

        // Assert
        Assert.Equal(2, result.Page);
        Assert.Equal(1, result.PageSize);
        Assert.Equal(4, result.TotalCount);
        Assert.Equal("Alice", Assert.Single(result.Data).FirstName);
    }

    [Fact]
    public async Task GetPagedAsync_Should_Order_By_Rank_And_Break_Ties_Across_Pages()
    {
        // Arrange
        var cancellationToken = TestContext.Current.CancellationToken;
        var higherRank = CreatePositionType("Zeta", 1);
        var expiredRank = CreatePositionType("Alpha", int.MaxValue);
        expiredRank.ExpiryDate = expiredRank.EffectiveDate.AddYears(1);
        _dbContext.PositionTypes.AddRange(higherRank, expiredRank, CreatePositionType(string.Empty, 2));

        var earlierLastName = CreateUser("Zoe", "Adams", 1, true, higherRank.Code);
        var earlierFirstName = CreateUser("Aaron", "Baker", 1, true, higherRank.Code);
        var lowerId = CreateUser("Alex", "Baker", 1, true, higherRank.Code);
        lowerId.Id = new Guid("10000000-0000-0000-0000-000000000001");
        var higherId = CreateUser("Alex", "Baker", 1, true, higherRank.Code);
        higherId.Id = new Guid("10000000-0000-0000-0000-000000000002");
        higherId.IdirName = "alex.baker.second";
        var expiredRankUser = CreateUser("Eve", "Adams", 1, true, expiredRank.Code);
        var emptyRankUser = CreateUser("Bea", "Adams", 1, true, string.Empty);
        var unknownRankUser = CreateUser("Cal", "Adams", 1, true, "Unknown");
        var nullRankUser = CreateUser("Dan", "Adams", 1, true);
        _dbContext.Users.AddRange(
            nullRankUser,
            unknownRankUser,
            emptyRankUser,
            expiredRankUser,
            higherId,
            lowerId,
            earlierFirstName,
            earlierLastName
        );
        await _dbContext.SaveChangesAsync(cancellationToken);

        // Act
        var queryParams = new PagedUserQueryParams { Page = 1, PageSize = 3 };
        var first = await _userService.GetPagedAsync(queryParams, cancellationToken);
        var second = await _userService.GetPagedAsync(queryParams with { Page = 2 }, cancellationToken);
        var third = await _userService.GetPagedAsync(queryParams with { Page = 3 }, cancellationToken);

        // Assert
        Assert.Equal(8, first.TotalCount);
        Assert.Equal(8, second.TotalCount);
        Assert.Equal(8, third.TotalCount);
        Assert.Equal([earlierLastName.Id, earlierFirstName.Id, lowerId.Id], first.Data.Select(user => user.Id));
        Assert.Equal([higherId.Id, expiredRankUser.Id, emptyRankUser.Id], second.Data.Select(user => user.Id));
        Assert.Equal([unknownRankUser.Id, nullRankUser.Id], third.Data.Select(user => user.Id));
    }

    [Fact]
    public async Task GetPagedAsync_Should_Use_Updated_Display_Order_And_Keep_Unpaged_Name_Order()
    {
        // Arrange
        var cancellationToken = TestContext.Current.CancellationToken;
        var firstRank = CreatePositionType("Alpha", 1);
        var secondRank = CreatePositionType("Zeta", 2);
        var firstByLastName = CreateUser("Zoe", "Adams", 1, true, firstRank.Code);
        var secondByLastName = CreateUser("Ada", "Zimmer", 1, true, secondRank.Code);
        _dbContext.PositionTypes.AddRange(firstRank, secondRank);
        _dbContext.Users.AddRange(firstByLastName, secondByLastName);
        await _dbContext.SaveChangesAsync(cancellationToken);

        // Act
        var initial = await _userService.GetPagedAsync(cancellationToken: cancellationToken);
        firstRank.DisplayOrder = 3;
        await _dbContext.SaveChangesAsync(cancellationToken);
        var updated = await _userService.GetPagedAsync(cancellationToken: cancellationToken);
        var unpaged = await _userService.GetAllAsync(cancellationToken: cancellationToken);

        // Assert
        Assert.Equal(2, initial.TotalCount);
        Assert.Equal(2, updated.TotalCount);
        Assert.Equal([firstByLastName.Id, secondByLastName.Id], initial.Data.Select(user => user.Id));
        Assert.Equal([secondByLastName.Id, firstByLastName.Id], updated.Data.Select(user => user.Id));
        Assert.Equal([firstByLastName.Id, secondByLastName.Id], unpaged.Select(user => user.Id));
    }

    [Fact]
    public async Task GetPagedAsync_Should_Apply_Defaults_And_Clamp_PageSize()
    {
        // Arrange
        await SeedTestData();

        // Act
        var defaults = await _userService.GetPagedAsync(null, TestContext.Current.CancellationToken);
        var clamped = await _userService.GetPagedAsync(
            new PagedUserQueryParams { Page = 0, PageSize = 1000 },
            TestContext.Current.CancellationToken
        );

        // Assert
        Assert.Equal(1, defaults.Page);
        Assert.Equal(25, defaults.PageSize);
        Assert.Equal(1, clamped.Page);
        Assert.Equal(150, clamped.PageSize);
    }

    [Fact]
    public async Task GetPagedAsync_Should_Apply_Search_And_IsEnabled_Filters()
    {
        // Arrange
        await SeedTestData();

        // Act
        var bySearch = await _userService.GetPagedAsync(
            new PagedUserQueryParams { Search = "Doe" },
            TestContext.Current.CancellationToken
        );
        var disabled = await _userService.GetPagedAsync(
            new PagedUserQueryParams { IsEnabled = false },
            TestContext.Current.CancellationToken
        );

        // Assert
        Assert.Equal("Jane", Assert.Single(bySearch.Data).FirstName);
        Assert.Equal(1, bySearch.TotalCount);
        Assert.Equal("Bob", Assert.Single(disabled.Data).FirstName);
    }

    [Fact]
    public async Task GetPagedAsync_Should_Filter_By_Multiple_Locations()
    {
        // Arrange
        await SeedTestData();

        // Act
        var result = await _userService.GetPagedAsync(
            new PagedUserQueryParams { LocationId = [1, 2] },
            TestContext.Current.CancellationToken
        );

        // Assert
        Assert.Equal(3, result.TotalCount);
        Assert.Equal(["Jane", "Bob", "John"], result.Data.Select(u => u.FirstName));
    }

    [Fact]
    public async Task GetPagedAsync_Should_Order_By_Rank_With_Location_Union_Search_And_Status_Filters()
    {
        // Arrange
        await SeedTestData();
        var location3 = await _dbContext
            .Locations.AsNoTracking()
            .FirstAsync(l => l.Id != 1 && l.Id != 2, TestContext.Current.CancellationToken);
        var higherRank = CreatePositionType("Zeta", 10);
        var lowerRank = CreatePositionType("Alpha", 20);
        _dbContext.PositionTypes.AddRange(higherRank, lowerRank);
        _dbContext.Users.AddRange(
            CreateUser("Victor", "Johnstone", 1, true, lowerRank.Code),
            CreateUser("Zed", "Johnstone", 2, true, higherRank.Code),
            CreateUser("Yan", "Johnstone", location3.Id, true, higherRank.Code),
            CreateUser("Xia", "Johnstone", null, true, higherRank.Code),
            CreateUser("Walt", "Johnstone", 1, false, higherRank.Code)
        );
        await _dbContext.SaveChangesAsync(TestContext.Current.CancellationToken);

        // Act
        var union = await _userService.GetPagedAsync(
            new PagedUserQueryParams { LocationId = [1, 2] },
            TestContext.Current.CancellationToken
        );
        var unionSearch = await _userService.GetPagedAsync(
            new PagedUserQueryParams { LocationId = [1, 2], Search = "Johnstone" },
            TestContext.Current.CancellationToken
        );
        var unionSearchEnabled = await _userService.GetPagedAsync(
            new PagedUserQueryParams
            {
                LocationId = [1, 2],
                Search = "Johnstone",
                IsEnabled = true,
            },
            TestContext.Current.CancellationToken
        );
        var singleLocation = await _userService.GetPagedAsync(
            new PagedUserQueryParams { LocationId = [location3.Id] },
            TestContext.Current.CancellationToken
        );
        var paged = await _userService.GetPagedAsync(
            new PagedUserQueryParams
            {
                LocationId = [1, 2],
                Search = "Johnstone",
                IsEnabled = true,
                Page = 2,
                PageSize = 1,
            },
            TestContext.Current.CancellationToken
        );

        // Assert
        Assert.Equal(6, union.TotalCount);
        Assert.Equal(["Walt", "Zed", "Victor", "Jane", "Bob", "John"], union.Data.Select(u => u.FirstName));

        Assert.Equal(3, unionSearch.TotalCount);
        Assert.Equal(["Walt", "Zed", "Victor"], unionSearch.Data.Select(u => u.FirstName));

        Assert.Equal(2, unionSearchEnabled.TotalCount);
        Assert.Equal(["Zed", "Victor"], unionSearchEnabled.Data.Select(u => u.FirstName));

        Assert.Equal(2, paged.TotalCount);
        Assert.Equal("Victor", Assert.Single(paged.Data).FirstName);

        Assert.Equal(1, singleLocation.TotalCount);
        Assert.Equal("Yan", Assert.Single(singleLocation.Data).FirstName);
    }

    [Fact]
    public async Task GetPagedAsync_Should_Page_Within_Location_Union_And_Keep_Total_Count()
    {
        // Arrange
        await SeedTestData();
        var query = new PagedUserQueryParams
        {
            LocationId = [1, 2],
            Page = 2,
            PageSize = 2,
        };

        // Act
        var result = await _userService.GetPagedAsync(query, TestContext.Current.CancellationToken);

        // Assert
        Assert.Equal(3, result.TotalCount);
        Assert.Equal("John", Assert.Single(result.Data).FirstName);
    }

    private static PositionType CreatePositionType(string code, int displayOrder) =>
        new()
        {
            Code = code,
            Description = code,
            DisplayOrder = displayOrder,
            EffectiveDate = DateTimeOffset.UnixEpoch,
        };

    private static User CreateUser(
        string firstName,
        string lastName,
        int? homeLocationId,
        bool isEnabled,
        string? rank = null
    ) =>
        new()
        {
            Id = Guid.NewGuid(),
            IdirName = $"{firstName}.{lastName}".ToLowerInvariant(),
            IdirId = Guid.NewGuid(),
            IsEnabled = isEnabled,
            Rank = rank,
            FirstName = firstName,
            LastName = lastName,
            Gender = Gender.Male,
            Email = $"{firstName}.{lastName}@example.com".ToLowerInvariant(),
            HomeLocationId = homeLocationId,
        };

    [Fact]
    public async Task GetPagedAsync_Should_Reject_Unknown_Location()
    {
        // Arrange
        await SeedTestData();
        var queryParams = new PagedUserQueryParams { LocationId = [1, 9999] };

        // Act & Assert
        var ex = await Assert.ThrowsAsync<InvalidOperationException>(() =>
            _userService.GetPagedAsync(queryParams, TestContext.Current.CancellationToken)
        );
        Assert.Contains("9999", ex.Message);
    }

    [Fact]
    public async Task GetAllAsync_Should_Filter_By_Search_Matching_FirstName()
    {
        // Arrange
        await SeedTestData();
        var queryParams = new UserQueryParams { Search = "John" };

        // Act
        var result = await _userService.GetAllAsync(queryParams, TestContext.Current.CancellationToken);

        // Assert
        Assert.Equal(2, result.Count);
        Assert.Contains(result, u => u.FirstName == "John" && u.LastName == "Smith");
        Assert.Contains(result, u => u.FirstName == "Alice" && u.LastName == "Johnson");
    }

    [Fact]
    public async Task GetAllAsync_Should_Filter_By_Search_Matching_LastName()
    {
        // Arrange
        await SeedTestData();
        var queryParams = new UserQueryParams { Search = "Doe" };

        // Act
        var result = await _userService.GetAllAsync(queryParams, TestContext.Current.CancellationToken);

        // Assert
        Assert.Single(result);
        Assert.Equal("Jane", result.First().FirstName);
        Assert.Equal("Doe", result.First().LastName);
    }

    [Theory]
    [InlineData("jane", false, 1)]
    [InlineData("doe", false, 1)]
    [InlineData("john", false, 2)]
    [InlineData("badge-002", true, 1)]
    public async Task GetAllAsync_Should_Match_Search_CaseInsensitively(
        string search,
        bool userBadgeNumberEnabled,
        int expectedCount
    )
    {
        // Arrange
        await SeedTestData();
        var userService = CreateUserService(userBadgeNumberEnabled);
        var queryParams = new UserQueryParams { Search = search };

        // Act
        var result = await userService.GetAllAsync(queryParams, TestContext.Current.CancellationToken);

        // Assert
        Assert.Equal(expectedCount, result.Count);
    }

    [Fact]
    public async Task GetAllAsync_Should_Handle_Partial_Search_Match_On_FirstName()
    {
        // Arrange
        await SeedTestData();
        var queryParams = new UserQueryParams { Search = "Jo" };

        // Act
        var result = await _userService.GetAllAsync(queryParams, TestContext.Current.CancellationToken);

        // Assert
        Assert.Equal(3, result.Count);
        Assert.Contains(result, u => u.FirstName == "John" && u.LastName == "Smith");
        Assert.Contains(result, u => u.FirstName == "Alice" && u.LastName == "Johnson");
        Assert.Contains(result, u => u.FirstName == "Bob" && u.LastName == "Jones");
    }

    [Fact]
    public async Task GetAllAsync_Should_Return_Empty_When_No_Match()
    {
        // Arrange
        await SeedTestData();
        var queryParams = new UserQueryParams { Search = "NonExistent" };

        // Act
        var result = await _userService.GetAllAsync(queryParams, TestContext.Current.CancellationToken);

        // Assert
        Assert.Empty(result);
    }

    [Fact]
    public async Task GetAllAsync_Should_Handle_Empty_Search_Filter()
    {
        // Arrange
        await SeedTestData();
        var queryParams = new UserQueryParams { Search = "" };

        // Act
        var result = await _userService.GetAllAsync(queryParams, TestContext.Current.CancellationToken);

        // Assert
        Assert.Equal(4, result.Count);
    }

    [Fact]
    public async Task GetAllAsync_Should_Search_BadgeNumber_When_FeatureFlag_Enabled()
    {
        // Arrange
        await SeedTestData();
        var userService = CreateUserService(userBadgeNumberEnabled: true);
        var queryParams = new UserQueryParams { Search = "BADGE-003" };

        // Act
        var result = await userService.GetAllAsync(queryParams, TestContext.Current.CancellationToken);

        // Assert
        Assert.Single(result);
        Assert.Equal("Bob", result.First().FirstName);
        Assert.Equal("Jones", result.First().LastName);
    }

    [Fact]
    public async Task GetAllAsync_Should_Not_Search_BadgeNumber_When_FeatureFlag_Disabled()
    {
        // Arrange
        await SeedTestData();
        var userService = CreateUserService(userBadgeNumberEnabled: false);
        var queryParams = new UserQueryParams { Search = "BADGE-003" };

        // Act
        var result = await userService.GetAllAsync(queryParams, TestContext.Current.CancellationToken);

        // Assert
        Assert.Empty(result);
    }

    [Fact]
    public async Task GetByIdAsync_Should_Return_User_When_Found()
    {
        // Arrange
        await SeedTestData();
        var existingUser = await _dbContext.Users.FirstAsync(TestContext.Current.CancellationToken);

        // Act
        var result = await _userService.GetByIdAsync(existingUser.Id, TestContext.Current.CancellationToken);

        // Assert
        Assert.NotNull(result);
        Assert.Equal(existingUser.Id, result.Id);
        Assert.Equal(existingUser.FirstName, result.FirstName);
        Assert.Equal(existingUser.LastName, result.LastName);
    }

    [Fact]
    public async Task GetByIdAsync_Should_Return_Null_When_Not_Found()
    {
        // Arrange
        await SeedTestData();

        // Act
        var result = await _userService.GetByIdAsync(Guid.NewGuid(), TestContext.Current.CancellationToken);

        // Assert
        Assert.Null(result);
    }

    [Fact]
    public async Task GetNameByIdAsync_WhenUserIsDisabled_ReturnsName()
    {
        var cancellationToken = TestContext.Current.CancellationToken;
        await SeedTestData();
        var disabledUser = await _dbContext.Users.SingleAsync(user => user.IdirName == "bjones", cancellationToken);

        Assert.False(disabledUser.IsEnabled);
        var result = await _userService.GetNameByIdAsync(disabledUser.Id, cancellationToken);

        Assert.Equal(new UserNameResponse("Bob", "Jones"), result);
    }

    [Fact]
    public async Task CreateAsync_Should_Create_New_User()
    {
        // Arrange
        var request = new UserRequestDto
        {
            IdirName = "TESTUSER",
            IsEnabled = true,
            FirstName = "Test",
            LastName = "User",
            Email = "test.user@example.com",
            Gender = Gender.Other,
            Rank = "Deputy Sheriff",
            BadgeNumber = "BADGE-NEW",
            EmployeeNumber = "EMP-001",
            HomeLocationId = 1,
        };

        // Act
        var result = await _userService.CreateAsync(request, TestContext.Current.CancellationToken);

        // Assert
        Assert.NotEqual(Guid.Empty, result.Id);
        Assert.Equal("testuser", result.IdirName);
        Assert.Null(result.IdirId);
        Assert.Equal("Test", result.FirstName);
        Assert.Equal("User", result.LastName);
        Assert.Equal("test.user@example.com", result.Email);
        Assert.Equal(Gender.Other, result.Gender);
        Assert.Equal("Deputy Sheriff", result.Rank);
        Assert.True(result.PendingRegistration);

        var userInDb = await _dbContext.Users.FindAsync([result.Id], TestContext.Current.CancellationToken);
        Assert.NotNull(userInDb);
        Assert.Equal("testuser", userInDb.IdirName);
        Assert.Null(userInDb.IdirId);
        Assert.Null(userInDb.LastLogin);
        Assert.True(userInDb.PendingRegistration);

        var userCreatedSignal = Assert.IsType<UserCreatedSignal>(Assert.Single(_eventDispatcher.PublishedSignals));
        Assert.Equal(result.Id, userCreatedSignal.UserId);
    }

    [Fact]
    public async Task CreateAsync_Should_Mark_User_As_PendingRegistration_When_IdirId_Is_Missing()
    {
        // Arrange
        var request = new UserRequestDto
        {
            IdirName = "pendinguser",
            IsEnabled = true,
            FirstName = "Pending",
            LastName = "User",
            Email = "pending.user@example.com",
            Gender = Gender.Other,
            Rank = "Deputy Sheriff",
            BadgeNumber = "BADGE-PENDING",
            EmployeeNumber = "EMP-002",
            HomeLocationId = 1,
        };

        // Act
        var result = await _userService.CreateAsync(request, TestContext.Current.CancellationToken);

        // Assert
        var userInDb = await _dbContext.Users.FindAsync([result.Id], TestContext.Current.CancellationToken);
        Assert.NotNull(userInDb);
        Assert.True(userInDb.PendingRegistration);
        Assert.Null(userInDb.IdirId);
    }

    [Fact]
    public async Task CreateAsync_Should_Throw_When_IdirName_Normalizes_To_Existing_User()
    {
        // Arrange
        await SeedTestData();
        var request = new UserRequestDto
        {
            IdirName = "  JSMITH  ",
            IsEnabled = true,
            FirstName = "Duplicate",
            LastName = "User",
            Email = "duplicate.user@example.com",
            Gender = Gender.Other,
            Rank = "Deputy Sheriff",
            BadgeNumber = "BADGE-DUPLICATE",
            EmployeeNumber = "EMP-003",
            HomeLocationId = 1,
        };

        // Act + Assert
        await Assert.ThrowsAsync<InvalidOperationException>(() =>
            _userService.CreateAsync(request, TestContext.Current.CancellationToken)
        );
    }

    [Fact]
    public async Task CreateAsync_Should_Throw_When_TrainingProfile_Is_Expired()
    {
        var expiredProfile = new TrainingProfileType
        {
            Code = "EXPIRED-PROFILE",
            Name = "Expired Profile",
            Description = "Expired profile",
            EffectiveDate = DateTimeOffset.UtcNow.AddDays(-30),
            ExpiryDate = DateTimeOffset.UtcNow.AddDays(-1),
        };
        _dbContext.TrainingProfileTypes.Add(expiredProfile);
        await _dbContext.SaveChangesAsync(TestContext.Current.CancellationToken);

        var request = new UserRequestDto
        {
            IdirName = "trainingprofileexpired",
            IsEnabled = true,
            FirstName = "Training",
            LastName = "Profile",
            Email = "training.profile@example.com",
            Gender = Gender.Other,
            Rank = "Deputy Sheriff",
            BadgeNumber = "BADGE-TP-EXPIRED",
            EmployeeNumber = "EMP-TP-EXPIRED",
            HomeLocationId = 1,
            TrainingProfileId = expiredProfile.Id,
        };

        await Assert.ThrowsAsync<InvalidOperationException>(() =>
            _userService.CreateAsync(request, TestContext.Current.CancellationToken)
        );
    }

    [Fact]
    public async Task UpdateAsync_Should_Throw_When_IdirName_Normalizes_To_Another_User()
    {
        await SeedTestData();
        var existingUser = await _dbContext.Users.SingleAsync(
            u => u.IdirName == "jdoe",
            TestContext.Current.CancellationToken
        );
        var request = new UserRequestDto
        {
            IdirName = "  JSMITH ",
            IsEnabled = true,
            FirstName = existingUser.FirstName,
            LastName = existingUser.LastName,
            Email = existingUser.Email,
            Gender = existingUser.Gender,
            Rank = existingUser.Rank ?? "",
            BadgeNumber = existingUser.BadgeNumber,
            EmployeeNumber = existingUser.EmployeeNumber ?? "",
            HomeLocationId = existingUser.HomeLocationId ?? 1,
        };

        await Assert.ThrowsAsync<InvalidOperationException>(() =>
            _userService.UpdateAsync(existingUser.Id, request, TestContext.Current.CancellationToken)
        );
    }

    [Fact]
    public async Task CreateAsync_Should_Trim_String_Fields()
    {
        // Arrange
        var request = new UserRequestDto
        {
            IdirName = "  TestUser  ",
            IsEnabled = true,
            FirstName = "  Test  ",
            LastName = "  User  ",
            Email = "  test.user@example.com  ",
            Gender = Gender.Female,
            Rank = "  Sergeant  ",
            BadgeNumber = "  BADGE-TRIM  ",
            EmployeeNumber = "  EMP-004  ",
            HomeLocationId = 1,
        };

        // Act
        var result = await _userService.CreateAsync(request, TestContext.Current.CancellationToken);

        // Assert
        Assert.Equal("testuser", result.IdirName);
        Assert.Equal("Test", result.FirstName);
        Assert.Equal("User", result.LastName);
        Assert.Equal("test.user@example.com", result.Email);
        Assert.Equal(Gender.Female, result.Gender);
        Assert.Equal("Sergeant", result.Rank);

        var userInDb = await _dbContext.Users.FindAsync([result.Id], TestContext.Current.CancellationToken);
        Assert.NotNull(userInDb);
        Assert.Equal("testuser", userInDb.IdirName);
    }

    [Fact]
    public async Task UpdateAsync_Should_Update_Existing_User()
    {
        // Arrange
        await SeedTestData();
        var existingUser = await _dbContext.Users.FirstAsync(TestContext.Current.CancellationToken);
        var originalLastLogin = existingUser.LastLogin;
        var originalIdirId = existingUser.IdirId;
        var request = new UserRequestDto
        {
            IdirName = "UpdatedUser ",
            IsEnabled = false,
            FirstName = "Updated",
            LastName = "Name",
            Email = "updated@example.com",
            Gender = Gender.Male,
            Rank = "Sergeant",
            BadgeNumber = "BADGE-005",
            EmployeeNumber = "EMP-005",
            HomeLocationId = 5,
        };

        // Act
        var result = await _userService.UpdateAsync(existingUser.Id, request, TestContext.Current.CancellationToken);

        // Assert
        Assert.NotNull(result);
        Assert.Equal(existingUser.Id, result.Id);
        Assert.False(result.IsEnabled);
        Assert.Equal("updateduser", result.IdirName);
        Assert.Equal("Updated", result.FirstName);
        Assert.Equal("Name", result.LastName);
        Assert.Equal(originalIdirId, result.IdirId);
        Assert.Equal("updated@example.com", result.Email);
        Assert.Equal(5, result.HomeLocationId);
        var signal = Assert.IsType<UserHomeLocationChangedSignal>(Assert.Single(_eventDispatcher.PublishedSignals));
        Assert.Equal(existingUser.Id, signal.UserId);

        var userInDb = await _dbContext.Users.FindAsync([existingUser.Id], TestContext.Current.CancellationToken);
        Assert.NotNull(userInDb);
        Assert.Equal("updateduser", userInDb.IdirName);
        Assert.Equal(originalIdirId, userInDb.IdirId);
        Assert.Equal(originalLastLogin, userInDb.LastLogin);
    }

    [Fact]
    public async Task UpdateAsync_Should_Return_Null_When_User_Not_Found()
    {
        // Arrange
        await SeedTestData();
        var request = new UserRequestDto
        {
            IdirName = "testuser",
            IsEnabled = true,
            FirstName = "Test",
            LastName = "User",
            Email = "test@example.com",
            Gender = Gender.Female,
            Rank = "Deputy Sheriff",
            BadgeNumber = "BADGE-001",
            EmployeeNumber = "EMP-006",
            HomeLocationId = 1,
        };

        // Act
        var result = await _userService.UpdateAsync(Guid.NewGuid(), request, TestContext.Current.CancellationToken);

        // Assert
        Assert.Null(result);
    }

    [Fact]
    public async Task UpdateAsync_Should_Trim_String_Fields()
    {
        // Arrange
        await SeedTestData();
        var existingUser = await _dbContext.Users.FirstAsync(TestContext.Current.CancellationToken);
        var homeLocationId = existingUser.HomeLocationId ?? 1;
        existingUser.HomeLocationId = homeLocationId;
        await _dbContext.SaveChangesAsync(TestContext.Current.CancellationToken);
        var request = new UserRequestDto
        {
            IdirName = "  UpdatedUser  ",
            IsEnabled = true,
            FirstName = "  Updated  ",
            LastName = "  Name  ",
            Email = "  updated@example.com  ",
            Gender = Gender.Other,
            Rank = "  Deputy Sheriff  ",
            BadgeNumber = "  BADGE-001  ",
            EmployeeNumber = "  EMP-007  ",
            HomeLocationId = homeLocationId,
        };

        // Act
        var result = await _userService.UpdateAsync(existingUser.Id, request, TestContext.Current.CancellationToken);

        // Assert
        Assert.NotNull(result);
        Assert.Equal("updateduser", result.IdirName);
        Assert.Equal("Updated", result.FirstName);
        Assert.Equal("Name", result.LastName);
        Assert.Equal("updated@example.com", result.Email);
        Assert.Empty(_eventDispatcher.PublishedSignals);

        var userInDb = await _dbContext.Users.FindAsync([existingUser.Id], TestContext.Current.CancellationToken);
        Assert.NotNull(userInDb);
        Assert.Equal("updateduser", userInDb.IdirName);
    }

    [Fact]
    public async Task UpdateAsync_Should_Throw_When_TrainingProfile_Is_Not_Yet_Effective()
    {
        await SeedTestData();
        var existingUser = await _dbContext.Users.FirstAsync(TestContext.Current.CancellationToken);

        var futureProfile = new TrainingProfileType
        {
            Code = "FUTURE-PROFILE",
            Name = "Future Profile",
            Description = "Future profile",
            EffectiveDate = DateTimeOffset.UtcNow.AddDays(3),
            ExpiryDate = null,
        };
        _dbContext.TrainingProfileTypes.Add(futureProfile);
        await _dbContext.SaveChangesAsync(TestContext.Current.CancellationToken);

        var request = new UserRequestDto
        {
            IdirName = "updateduser",
            IsEnabled = true,
            FirstName = "Updated",
            LastName = "User",
            Email = "updated.user@example.com",
            Gender = Gender.Other,
            Rank = "Deputy Sheriff",
            BadgeNumber = "BADGE-TP-FUTURE",
            EmployeeNumber = "EMP-TP-FUTURE",
            HomeLocationId = 1,
            TrainingProfileId = futureProfile.Id,
        };

        await Assert.ThrowsAsync<InvalidOperationException>(() =>
            _userService.UpdateAsync(existingUser.Id, request, TestContext.Current.CancellationToken)
        );
    }

    [Fact]
    public async Task UpdateAsync_Should_Preserve_Existing_IdirId_And_PendingRegistration_When_Request_Omits_IdirId()
    {
        // Arrange
        await SeedTestData();
        var existingUser = await _dbContext.Users.FirstAsync(TestContext.Current.CancellationToken);
        existingUser.PendingRegistration = true;
        await _dbContext.SaveChangesAsync(TestContext.Current.CancellationToken);

        var request = new UserRequestDto
        {
            IdirName = "updateduser",
            IsEnabled = true,
            FirstName = "Updated",
            LastName = "User",
            Email = "updated.user@example.com",
            Gender = Gender.Other,
            Rank = "Deputy Sheriff",
            BadgeNumber = "BADGE-001",
            EmployeeNumber = "EMP-008",
            HomeLocationId = 1,
        };

        // Act
        var result = await _userService.UpdateAsync(existingUser.Id, request, TestContext.Current.CancellationToken);

        // Assert
        Assert.NotNull(result);
        var userInDb = await _dbContext.Users.FindAsync([existingUser.Id], TestContext.Current.CancellationToken);
        Assert.NotNull(userInDb);
        Assert.Equal(existingUser.IdirId, userInDb.IdirId);
        Assert.True(userInDb.PendingRegistration);
    }

    [Fact]
    public async Task AssignRoleAsync_Should_Create_UserRole_When_User_And_Role_Exist()
    {
        // Arrange
        await SeedTestData();
        var user = await _dbContext.Users.SingleAsync(
            x => x.IdirName == "jsmith",
            TestContext.Current.CancellationToken
        );
        _dbContext.Roles.Add(
            new Role
            {
                Id = 100,
                Name = "Supervisor",
                Description = "Supervisor role",
            }
        );
        await _dbContext.SaveChangesAsync(TestContext.Current.CancellationToken);

        // Frontend sends date strings only (yyyy-MM-dd format).
        var requestEffectiveDate = "2026-01-10";
        var requestExpiryDate = "2026-01-20";
        // DB stores UTC instants.
        var expectedStoredEffectiveDateUtc = new DateTimeOffset(2026, 1, 10, 8, 0, 0, TimeSpan.Zero);
        var expectedStoredExpiryDateUtc = new DateTimeOffset(2026, 1, 21, 7, 59, 59, 999, TimeSpan.Zero);
        // API response should be converted back to user's home-location timezone.
        var expectedResponseEffectiveDate = new DateTimeOffset(2026, 1, 10, 0, 0, 0, TimeSpan.FromHours(-8));
        var expectedResponseExpiryDate = new DateTimeOffset(2026, 1, 20, 23, 59, 59, 999, TimeSpan.FromHours(-8));
        var request = new AssignUserRoleRequestDto
        {
            RoleId = 100,
            EffectiveDate = requestEffectiveDate,
            ExpiryDate = requestExpiryDate,
        };

        // Act
        var result = await _userService.AssignRoleAsync(user.Id, request, TestContext.Current.CancellationToken);

        // Assert
        Assert.NotNull(result);
        Assert.True(result.Id > 0);
        Assert.Equal(user.Id, result.UserId);
        Assert.Equal(100, result.RoleId);
        Assert.Equal(expectedResponseEffectiveDate, result.EffectiveDate);
        Assert.Equal(expectedResponseExpiryDate, result.ExpiryDate);
        Assert.Null(result.ExpiryReason);

        var userRole = await _dbContext.UserRoles.SingleAsync(
            x => x.UserId == user.Id && x.RoleId == 100,
            TestContext.Current.CancellationToken
        );
        Assert.Equal(expectedStoredEffectiveDateUtc, userRole.EffectiveDate);
        Assert.Equal(expectedStoredExpiryDateUtc, userRole.ExpiryDate);
        Assert.Null(userRole.ExpiryReason);
    }

    [Fact]
    public async Task AssignRoleAsync_Should_Update_Existing_UserRole_And_Clear_ExpiryReason()
    {
        // Arrange
        await SeedTestData();
        var user = await _dbContext.Users.SingleAsync(
            x => x.IdirName == "jsmith",
            TestContext.Current.CancellationToken
        );
        _dbContext.Roles.Add(
            new Role
            {
                Id = 101,
                Name = "Court Lead",
                Description = "Court Lead role",
            }
        );

        var existingEffectiveDate = DateTimeOffset.UtcNow.AddDays(-20);
        var existingExpiryDate = DateTimeOffset.UtcNow.AddDays(10);
        _dbContext.UserRoles.Add(
            new UserRole
            {
                UserId = user.Id,
                RoleId = 101,
                EffectiveDate = existingEffectiveDate,
                ExpiryDate = existingExpiryDate,
                ExpiryReason = "PERSONAL",
            }
        );
        await _dbContext.SaveChangesAsync(TestContext.Current.CancellationToken);

        // Frontend sends date strings only (yyyy-MM-dd format).
        var updatedRequestEffectiveDate = "2026-02-10";
        var updatedRequestExpiryDate = "2026-02-15";
        // DB stores UTC instants.
        var expectedStoredUpdatedEffectiveDateUtc = new DateTimeOffset(2026, 2, 10, 8, 0, 0, TimeSpan.Zero);
        var expectedStoredUpdatedExpiryDateUtc = new DateTimeOffset(2026, 2, 16, 7, 59, 59, 999, TimeSpan.Zero);
        // API response should be converted back to user's home-location timezone.
        var expectedResponseUpdatedEffectiveDate = new DateTimeOffset(2026, 2, 10, 0, 0, 0, TimeSpan.FromHours(-8));
        var expectedResponseUpdatedExpiryDate = new DateTimeOffset(
            2026,
            2,
            15,
            23,
            59,
            59,
            999,
            TimeSpan.FromHours(-8)
        );
        var request = new AssignUserRoleRequestDto
        {
            RoleId = 101,
            EffectiveDate = updatedRequestEffectiveDate,
            ExpiryDate = updatedRequestExpiryDate,
        };

        // Act
        var result = await _userService.AssignRoleAsync(user.Id, request, TestContext.Current.CancellationToken);

        // Assert
        Assert.Equal(expectedResponseUpdatedEffectiveDate, result.EffectiveDate);
        Assert.Equal(expectedResponseUpdatedExpiryDate, result.ExpiryDate);
        Assert.Null(result.ExpiryReason);

        var userRole = await _dbContext.UserRoles.SingleAsync(
            x => x.UserId == user.Id && x.RoleId == 101,
            TestContext.Current.CancellationToken
        );
        Assert.Equal(expectedStoredUpdatedEffectiveDateUtc, userRole.EffectiveDate);
        Assert.Equal(expectedStoredUpdatedExpiryDateUtc, userRole.ExpiryDate);
        Assert.Null(userRole.ExpiryReason);
    }

    [Fact]
    public async Task AssignRoleAsync_Should_Throw_When_User_Does_Not_Exist()
    {
        // Arrange
        _dbContext.Roles.Add(
            new Role
            {
                Id = 100,
                Name = "Supervisor",
                Description = "Supervisor role",
            }
        );
        await _dbContext.SaveChangesAsync(TestContext.Current.CancellationToken);

        // Act + Assert
        await Assert.ThrowsAsync<KeyNotFoundException>(() =>
            _userService.AssignRoleAsync(
                Guid.NewGuid(),
                new AssignUserRoleRequestDto { RoleId = 100, EffectiveDate = "2026-01-10" },
                TestContext.Current.CancellationToken
            )
        );
    }

    [Fact]
    public async Task AssignRoleAsync_Should_Throw_When_Role_Does_Not_Exist()
    {
        // Arrange
        await SeedTestData();
        var user = await _dbContext.Users.FirstAsync(TestContext.Current.CancellationToken);

        // Act + Assert
        await Assert.ThrowsAsync<KeyNotFoundException>(() =>
            _userService.AssignRoleAsync(
                user.Id,
                new AssignUserRoleRequestDto { RoleId = 9999, EffectiveDate = "2026-01-10" },
                TestContext.Current.CancellationToken
            )
        );
    }

    [Fact]
    public async Task GetRolesAsync_Should_Return_Assigned_Roles_For_User()
    {
        // Arrange
        await SeedTestData();
        var user = await _dbContext.Users.FirstAsync(TestContext.Current.CancellationToken);
        _dbContext.Roles.Add(
            new Role
            {
                Id = 200,
                Name = "Court Lead",
                Description = "Court Lead role",
            }
        );
        _dbContext.UserRoles.Add(
            new UserRole
            {
                UserId = user.Id,
                RoleId = 200,
                EffectiveDate = new DateTimeOffset(2026, 1, 10, 8, 0, 0, TimeSpan.Zero),
                ExpiryDate = new DateTimeOffset(2026, 1, 21, 7, 59, 59, 999, TimeSpan.Zero),
            }
        );
        await _dbContext.SaveChangesAsync(TestContext.Current.CancellationToken);

        // Act
        var result = await _userService.GetRolesAsync(user.Id, TestContext.Current.CancellationToken);

        // Assert
        Assert.Single(result);
        var role = result.Single();
        Assert.Equal(user.Id, role.UserId);
        Assert.Equal(200, role.RoleId);
        Assert.Equal(new DateTimeOffset(2026, 1, 10, 0, 0, 0, TimeSpan.FromHours(-8)), role.EffectiveDate);
        Assert.Equal(new DateTimeOffset(2026, 1, 20, 23, 59, 59, 999, TimeSpan.FromHours(-8)), role.ExpiryDate);
    }

    [Fact]
    public async Task GetRolesAsync_Should_Throw_When_User_Does_Not_Exist()
    {
        // Act + Assert
        await Assert.ThrowsAsync<KeyNotFoundException>(() =>
            _userService.GetRolesAsync(Guid.NewGuid(), TestContext.Current.CancellationToken)
        );
    }

    [Fact]
    public async Task ExpireRoleAsync_Should_Expire_UserRole_When_Assignment_Exists()
    {
        // Arrange
        await SeedTestData();
        var user = await _dbContext.Users.FirstAsync(TestContext.Current.CancellationToken);
        _dbContext.Roles.Add(
            new Role
            {
                Id = 201,
                Name = "Court Lead",
                Description = "Court Lead role",
            }
        );
        _dbContext.UserRoles.Add(
            new UserRole
            {
                UserId = user.Id,
                RoleId = 201,
                EffectiveDate = DateTimeOffset.UtcNow.AddDays(-5),
                ExpiryDate = null,
                ExpiryReason = null,
            }
        );
        await _dbContext.SaveChangesAsync(TestContext.Current.CancellationToken);

        var beforeExpire = DateTimeOffset.UtcNow;
        var request = new ExpireUserRoleRequestDto { RoleId = 201, ExpiryReason = "ENTRYERR" };

        // Act
        var result = await _userService.ExpireRoleAsync(user.Id, request, TestContext.Current.CancellationToken);

        // Assert
        Assert.Equal(user.Id, result.UserId);
        Assert.Equal(201, result.RoleId);
        Assert.NotNull(result.ExpiryDate);
        Assert.Equal("ENTRYERR", result.ExpiryReason);

        var userRole = await _dbContext.UserRoles.SingleAsync(
            x => x.UserId == user.Id && x.RoleId == 201,
            TestContext.Current.CancellationToken
        );
        Assert.NotNull(userRole.ExpiryDate);
        Assert.True(userRole.ExpiryDate >= beforeExpire);
        Assert.Equal("ENTRYERR", userRole.ExpiryReason);

        const string timezoneId = "America/Vancouver";
        Assert.Equal(_timeZoneService.ToTimeZone(userRole.EffectiveDate, timezoneId), result.EffectiveDate);
        Assert.Equal(_timeZoneService.ToTimeZone(userRole.ExpiryDate!.Value, timezoneId), result.ExpiryDate);
    }

    [Fact]
    public async Task ExpireRoleAsync_Should_Throw_When_User_Does_Not_Exist()
    {
        // Act + Assert
        await Assert.ThrowsAsync<KeyNotFoundException>(() =>
            _userService.ExpireRoleAsync(
                Guid.NewGuid(),
                new ExpireUserRoleRequestDto { RoleId = 100, ExpiryReason = "PERSONAL" },
                TestContext.Current.CancellationToken
            )
        );
    }

    [Fact]
    public async Task ExpireRoleAsync_Should_Throw_When_Role_Assignment_Does_Not_Exist()
    {
        // Arrange
        await SeedTestData();
        var user = await _dbContext.Users.FirstAsync(TestContext.Current.CancellationToken);

        // Act + Assert
        await Assert.ThrowsAsync<KeyNotFoundException>(() =>
            _userService.ExpireRoleAsync(
                user.Id,
                new ExpireUserRoleRequestDto { RoleId = 9999, ExpiryReason = "PERSONAL" },
                TestContext.Current.CancellationToken
            )
        );
    }

    // --- Photo tests ---

    [Fact]
    public async Task GetPhotoAsync_Should_Return_Photo_When_User_Has_Photo()
    {
        // Arrange
        var photoBytes = "fake-image-data"u8.ToArray();
        var user = new User
        {
            Id = Guid.NewGuid(),
            IdirName = "photouser",
            IsEnabled = true,
            FirstName = "Photo",
            LastName = "User",
            Email = "photo@example.com",
            Gender = Gender.Other,
            Photo = photoBytes,
        };
        _dbContext.Users.Add(user);
        await _dbContext.SaveChangesAsync(TestContext.Current.CancellationToken);

        // Act
        var result = await _userService.GetPhotoAsync(user.Id, TestContext.Current.CancellationToken);

        // Assert
        Assert.NotNull(result);
        Assert.Equal(photoBytes, result);
    }

    [Fact]
    public async Task GetPhotoAsync_Should_Return_Null_When_User_Has_No_Photo()
    {
        // Arrange
        var user = new User
        {
            Id = Guid.NewGuid(),
            IdirName = "nophotouser",
            IsEnabled = true,
            FirstName = "No",
            LastName = "Photo",
            Email = "nophoto@example.com",
            Gender = Gender.Other,
            Photo = null,
        };
        _dbContext.Users.Add(user);
        await _dbContext.SaveChangesAsync(TestContext.Current.CancellationToken);

        // Act
        var result = await _userService.GetPhotoAsync(user.Id, TestContext.Current.CancellationToken);

        // Assert
        Assert.Null(result);
    }

    [Fact]
    public async Task GetPhotoAsync_Should_Return_Null_When_User_Does_Not_Exist()
    {
        // Act
        var result = await _userService.GetPhotoAsync(Guid.NewGuid(), TestContext.Current.CancellationToken);

        // Assert
        Assert.Null(result);
    }

    [Fact]
    public async Task UploadPhotoAsync_Should_Store_Photo_And_Return_Updated_User()
    {
        // Arrange
        var user = new User
        {
            Id = Guid.NewGuid(),
            IdirName = "uploaduser",
            IsEnabled = true,
            FirstName = "Upload",
            LastName = "User",
            Email = "upload@example.com",
            Gender = Gender.Other,
            Photo = null,
            LastPhotoUpdate = null,
        };
        _dbContext.Users.Add(user);
        await _dbContext.SaveChangesAsync(TestContext.Current.CancellationToken);

        var photoBytes = "new-photo-bytes"u8.ToArray();
        var beforeUpload = DateTimeOffset.UtcNow;

        // Act
        var result = await _userService.UploadPhotoAsync(user.Id, photoBytes, TestContext.Current.CancellationToken);

        // Assert
        Assert.NotNull(result);
        Assert.Equal(user.Id, result.Id);
        Assert.NotNull(result.LastPhotoUpdate);
        Assert.True(result.LastPhotoUpdate >= beforeUpload);

        var persisted = await _dbContext.Users.FindAsync([user.Id], TestContext.Current.CancellationToken);
        Assert.NotNull(persisted);
        Assert.Equal(photoBytes, persisted!.Photo);
        Assert.NotNull(persisted.LastPhotoUpdate);
    }

    [Fact]
    public async Task UploadPhotoAsync_Should_Replace_Existing_Photo()
    {
        // Arrange
        var originalPhoto = "original-photo"u8.ToArray();
        var user = new User
        {
            Id = Guid.NewGuid(),
            IdirName = "replaceuser",
            IsEnabled = true,
            FirstName = "Replace",
            LastName = "User",
            Email = "replace@example.com",
            Gender = Gender.Other,
            Photo = originalPhoto,
            LastPhotoUpdate = DateTimeOffset.UtcNow.AddDays(-1),
        };
        _dbContext.Users.Add(user);
        await _dbContext.SaveChangesAsync(TestContext.Current.CancellationToken);

        var newPhoto = "replaced-photo"u8.ToArray();
        var beforeUpload = DateTimeOffset.UtcNow;

        // Act
        var result = await _userService.UploadPhotoAsync(user.Id, newPhoto, TestContext.Current.CancellationToken);

        // Assert
        Assert.NotNull(result);
        Assert.True(result.LastPhotoUpdate >= beforeUpload);

        var persisted = await _dbContext.Users.FindAsync([user.Id], TestContext.Current.CancellationToken);
        Assert.Equal(newPhoto, persisted!.Photo);
    }

    [Fact]
    public async Task UploadPhotoAsync_Should_Return_Null_When_User_Does_Not_Exist()
    {
        // Act
        var result = await _userService.UploadPhotoAsync(
            Guid.NewGuid(),
            "photo"u8.ToArray(),
            TestContext.Current.CancellationToken
        );

        // Assert
        Assert.Null(result);
    }

    [Theory]
    [InlineData(null, 2, 0)]
    [InlineData(1, 1, 0)]
    [InlineData(1, 2, 1)]
    public async Task UpdateAsync_RecordsOnlyAnActualPreviousHome(
        int? previousHome,
        int nextHome,
        int expectedHistoryCount
    )
    {
        var ct = TestContext.Current.CancellationToken;
        var user = new User
        {
            Id = Guid.NewGuid(),
            IdirName = "history-user",
            FirstName = "History",
            LastName = "User",
            Email = "history@example.com",
            EmployeeNumber = "HISTORY-1",
            IsEnabled = true,
            HomeLocationId = previousHome,
        };
        _dbContext.Users.Add(user);
        await _dbContext.SaveChangesAsync(ct);
        _dbContext.ChangeTracker.Clear();
        var request = new UserRequestDto
        {
            IdirName = user.IdirName,
            FirstName = user.FirstName,
            LastName = user.LastName,
            Email = user.Email,
            EmployeeNumber = user.EmployeeNumber,
            IsEnabled = true,
            Gender = user.Gender,
            Rank = "Deputy Sheriff",
            HomeLocationId = nextHome,
        };

        var response = await _userService.UpdateAsync(user.Id, request, ct);
        Assert.NotNull(response);
        Assert.Equal(expectedHistoryCount, response.UserLocations.Count);
        _dbContext.ChangeTracker.Clear();
        var persisted = await _userService.GetByIdAsync(user.Id, ct);
        Assert.NotNull(persisted);
        Assert.Equal(nextHome, persisted.HomeLocationId);
        Assert.Equal(expectedHistoryCount, persisted.UserLocations.Count);
        if (expectedHistoryCount > 0)
        {
            var history = Assert.Single(persisted.UserLocations);
            Assert.Equal(previousHome, history.LocationId);
            Assert.Null(history.EffectiveFrom);
            var signal = Assert.IsType<UserHomeLocationChangedSignal>(Assert.Single(_eventDispatcher.PublishedSignals));
            Assert.Equal(signal.OccurredAtUtc, history.EffectiveUntil);
        }
        if (previousHome == nextHome)
            Assert.Empty(_eventDispatcher.PublishedSignals);
    }

    [Fact]
    public async Task UpdateAsync_PreservesHistoryInResponseWhenHomeLocationDoesNotChange()
    {
        var ct = TestContext.Current.CancellationToken;
        var request = new UserRequestDto
        {
            IdirName = "transferred-user",
            FirstName = "Transfer",
            LastName = "User",
            Email = "transfer@example.com",
            EmployeeNumber = "TRANSFER-1",
            IsEnabled = true,
            Gender = Gender.Male,
            Rank = "Deputy Sheriff",
            HomeLocationId = 1,
        };
        var created = await _userService.CreateAsync(request, ct);
        var transferred = await _userService.UpdateAsync(created.Id, request with { HomeLocationId = 2 }, ct);
        var expectedHistory = Assert.Single(Assert.IsType<UserResponse>(transferred).UserLocations);
        _dbContext.ChangeTracker.Clear();
        _eventDispatcher.PublishedSignals.Clear();

        var response = await _userService.UpdateAsync(
            created.Id,
            request with
            {
                HomeLocationId = 2,
                FirstName = "Updated",
                Rank = "Chief Sheriff",
            },
            ct
        );

        Assert.NotNull(response);
        Assert.Equal("Updated", response.FirstName);
        Assert.Equal("Chief Sheriff", response.Rank);
        Assert.Equal(2, response.HomeLocationId);
        var history = Assert.Single(response.UserLocations);
        Assert.Equal(expectedHistory.LocationId, history.LocationId);
        Assert.Equal(expectedHistory.EffectiveFrom, history.EffectiveFrom);
        Assert.Equal(expectedHistory.EffectiveUntil, history.EffectiveUntil);
        Assert.Empty(_eventDispatcher.PublishedSignals);
        Assert.Single(await _dbContext.UserLocations.AsNoTracking().ToListAsync(ct));
    }

    [Fact]
    public async Task UpdateAsync_ChainsTransfersAndProjectsHistoryInTheUserList()
    {
        var ct = TestContext.Current.CancellationToken;
        var request = new UserRequestDto
        {
            IdirName = "transfer-user",
            FirstName = "Transfer",
            LastName = "User",
            Email = "transfer@example.com",
            EmployeeNumber = "TRANSFER-1",
            IsEnabled = true,
            Gender = Gender.Male,
            Rank = "Deputy Sheriff",
            HomeLocationId = 1,
        };
        var created = await _userService.CreateAsync(request, ct);
        await _userService.UpdateAsync(created.Id, request with { HomeLocationId = 2 }, ct);
        _dbContext.ChangeTracker.Clear();
        await _userService.UpdateAsync(created.Id, request with { HomeLocationId = 5 }, ct);
        _dbContext.ChangeTracker.Clear();

        var user = Assert.Single(await _userService.GetAllAsync(cancellationToken: ct));
        var first = Assert.Single(user.UserLocations, location => location.LocationId == 1);
        var second = Assert.Single(user.UserLocations, location => location.LocationId == 2);
        Assert.Equal(5, user.HomeLocationId);
        Assert.Null(first.EffectiveFrom);
        Assert.Equal(first.EffectiveUntil, second.EffectiveFrom);
        Assert.True(second.EffectiveUntil > first.EffectiveUntil);
        Assert.DoesNotContain(user.UserLocations, location => location.LocationId == 5);
    }

    [Theory]
    [InlineData(false, 1, true)]
    [InlineData(true, 1, true)]
    [InlineData(true, 0, false)]
    [InlineData(true, -1, false)]
    public async Task UserLocation_EnforcesTheEffectiveRange(bool hasStart, int endOffsetDays, bool valid)
    {
        var ct = TestContext.Current.CancellationToken;
        await SeedTestData();
        var user = await _dbContext.Users.FirstAsync(ct);
        var start = new DateTimeOffset(2026, 11, 1, 0, 0, 0, TimeSpan.Zero);
        _dbContext.UserLocations.Add(
            new UserLocation
            {
                UserId = user.Id,
                LocationId = 1,
                EffectiveFrom = hasStart ? start : null,
                EffectiveUntil = start.AddDays(endOffsetDays),
            }
        );

        if (valid)
        {
            await _dbContext.SaveChangesAsync(ct);
            _dbContext.ChangeTracker.Clear();
            var history = Assert.Single(await _dbContext.UserLocations.ToListAsync(ct));
            Assert.Equal(start.AddDays(endOffsetDays), history.EffectiveUntil);
        }
        else
        {
            await Assert.ThrowsAsync<DbUpdateException>(() => _dbContext.SaveChangesAsync(ct));
        }
    }

    private sealed class RecordingEventDispatcher : IEventDispatcher
    {
        public List<object> PublishedSignals { get; } = [];

        public Task PublishAsync<TSignal>(TSignal signal, CancellationToken cancellationToken = default)
        {
            PublishedSignals.Add(signal!);
            return Task.CompletedTask;
        }
    }
}
