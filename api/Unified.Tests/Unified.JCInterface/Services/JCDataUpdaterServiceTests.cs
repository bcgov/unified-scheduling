using JCCommon.Clients.LocationServices;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging.Abstractions;
using Unified.Db;
using Unified.Db.Models;
using Unified.Db.Models.UserManagement;
using Unified.JCInterface.Options;
using Unified.JCInterface.Services;
using Unified.Tests.TestHelpers;
using Region = Unified.Db.Models.Region;

namespace Unified.Tests.JCInterface.Services;

public class JCDataUpdaterServiceTests : IAsyncLifetime
{
    private SqliteConnection _connection = null!;
    private UnifiedDbContext _dbContext = null!;

    public async ValueTask InitializeAsync()
    {
        _connection = new SqliteConnection("Data Source=:memory:");
        await _connection.OpenAsync(TestContext.Current.CancellationToken);

        var options = new DbContextOptionsBuilder<UnifiedDbContext>().UseSqlite(_connection).Options;
        _dbContext = new SqliteTestUnifiedDbContext(options);
        await _dbContext.Database.EnsureCreatedAsync(TestContext.Current.CancellationToken);

        _dbContext.Users.Add(
            new User
            {
                Id = User.SystemUser,
                IdirName = "system",
                IdirId = Guid.NewGuid(),
                IsEnabled = true,
                FirstName = "System",
                LastName = "User",
                Gender = Gender.Other,
            }
        );
        await _dbContext.SaveChangesAsync(TestContext.Current.CancellationToken);
    }

    public async ValueTask DisposeAsync()
    {
        await _dbContext.DisposeAsync();
        await _connection.DisposeAsync();
    }

    /// <summary>
    /// Builds a JCDataUpdaterService with a fake HTTP handler standing in for the
    /// JC Interface Location Services API, so no real network call is made.
    /// </summary>
    private JCDataUpdaterService CreateService(
        Func<HttpRequestMessage, string> responseFactory,
        JCInterfaceOptions? jcInterfaceOptions = null
    )
    {
        var handler = new FakeHttpMessageHandler(responseFactory);
        var httpClient = new HttpClient(handler) { BaseAddress = new Uri("https://jc-interface.example.com/") };
        var locationClient = new LocationServicesClient(httpClient);
        var optionsMonitor = new FakeOptionsMonitor<JCInterfaceOptions>(jcInterfaceOptions ?? new JCInterfaceOptions());

        return new JCDataUpdaterService(
            _dbContext,
            locationClient,
            NullLogger<JCDataUpdaterService>.Instance,
            optionsMonitor
        );
    }

    private JCDataUpdaterService CreateService(string responseJson, JCInterfaceOptions? jcInterfaceOptions = null) =>
        CreateService(_ => responseJson, jcInterfaceOptions);

    [Fact]
    public async Task SyncRegionsAsync_WhenCalledTwice_UpsertsRegionsWithoutDuplicating()
    {
        // Arrange
        const string regionsJson = """
            [
                { "regionId": 1, "regionName": "Vancouver Island", "regionLocations": [] },
                { "regionId": 2, "regionName": "Lower Mainland", "regionLocations": [] }
            ]
            """;
        var service = CreateService(regionsJson);

        // Act
        await service.SyncRegionsAsync(TestContext.Current.CancellationToken);
        await service.SyncRegionsAsync(TestContext.Current.CancellationToken);

        // Assert
        var regions = await _dbContext.Regions.ToListAsync(TestContext.Current.CancellationToken);
        Assert.Equal(2, regions.Count);
        Assert.Contains(regions, r => r.JustinId == 1 && r.Name == "Vancouver Island");
        Assert.Contains(regions, r => r.JustinId == 2 && r.Name == "Lower Mainland");
    }

    [Fact]
    public async Task SyncRegionsAsync_WhenExpireRegionsEnabled_ExpiresRegionsMissingFromJcInterface()
    {
        // Arrange
        _dbContext.Regions.Add(
            new Region
            {
                JustinId = 99,
                Name = "Stale Region",
                CreatedById = User.SystemUser,
            }
        );
        await _dbContext.SaveChangesAsync(TestContext.Current.CancellationToken);

        const string regionsJson = """
            [
                { "regionId": 1, "regionName": "Vancouver Island", "regionLocations": [] }
            ]
            """;
        var service = CreateService(regionsJson, new JCInterfaceOptions { ExpireRegions = true });

        // Act
        await service.SyncRegionsAsync(TestContext.Current.CancellationToken);

        // Assert
        var staleRegion = await _dbContext.Regions.SingleAsync(
            r => r.JustinId == 99,
            TestContext.Current.CancellationToken
        );
        Assert.NotNull(staleRegion.ExpiryDate);
    }

    [Fact]
    public async Task SyncLocationsAsync_WhenCalledTwice_UpsertsLocationsAndLinksToRegionWithoutDuplicating()
    {
        // Arrange
        _dbContext.Regions.Add(
            new Region
            {
                JustinId = 1,
                Name = "Vancouver Island",
                CreatedById = User.SystemUser,
            }
        );
        await _dbContext.SaveChangesAsync(TestContext.Current.CancellationToken);

        var service = CreateService(
            JcInterfaceLocationRoutes,
            new JCInterfaceOptions { AssociateUsersWithNoLocationToVictoria = false }
        );

        // Act
        await service.SyncLocationsAsync(TestContext.Current.CancellationToken);
        await service.SyncLocationsAsync(TestContext.Current.CancellationToken);

        // Assert
        var location = await _dbContext.Locations.SingleAsync(
            l => l.AgencyId == "AGENCY1",
            TestContext.Current.CancellationToken
        );
        Assert.Equal("Victoria Law Courts", location.Name);
        Assert.Equal("100", location.JustinLocationCode);
        var region = await _dbContext.Regions.SingleAsync(r => r.JustinId == 1, TestContext.Current.CancellationToken);
        Assert.Equal(region.Id, location.RegionId);
    }

    [Fact]
    public async Task SyncLocationsAsync_WhenRegionLookupFails_PreservesExistingRegionAssignment()
    {
        // Arrange
        var workingRegion = new Region
        {
            JustinId = 1,
            Name = "Vancouver Island",
            CreatedById = User.SystemUser,
        };
        var failingRegion = new Region
        {
            JustinId = 2,
            Name = "Lower Mainland",
            CreatedById = User.SystemUser,
        };
        _dbContext.Regions.AddRange(workingRegion, failingRegion);
        await _dbContext.SaveChangesAsync(TestContext.Current.CancellationToken);

        _dbContext.Locations.Add(
            new Location
            {
                AgencyId = "AGENCY2",
                Name = "Vancouver Law Courts",
                JustinLocationCode = "200",
                Timezone = "America/Vancouver",
                RegionId = failingRegion.Id,
                CreatedById = User.SystemUser,
            }
        );
        await _dbContext.SaveChangesAsync(TestContext.Current.CancellationToken);
        _dbContext.ChangeTracker.Clear();

        var service = CreateService(
            request =>
            {
                var path = request.RequestUri!.AbsolutePath;
                if (path.Contains("/regions/2/"))
                    throw new HttpRequestException("JC-Interface unavailable");
                if (path.Contains("/locations/codes"))
                    return "[100]";
                if (path.EndsWith("/locations"))
                    return """
                        [
                            { "codeType": "Location", "code": "AGENCY1", "shortDesc": "100", "longDesc": "Victoria Law Courts", "flex": "" },
                            { "codeType": "Location", "code": "AGENCY2", "shortDesc": "200", "longDesc": "Vancouver Law Courts", "flex": "" }
                        ]
                        """;
                return "[]";
            },
            new JCInterfaceOptions { AssociateUsersWithNoLocationToVictoria = false }
        );

        // Act
        await service.SyncLocationsAsync(TestContext.Current.CancellationToken);

        // Assert
        var locations = await _dbContext
            .Locations.AsNoTracking()
            .ToDictionaryAsync(l => l.AgencyId, l => l.RegionId, TestContext.Current.CancellationToken);
        Assert.Equal(workingRegion.Id, locations["AGENCY1"]);
        Assert.Equal(failingRegion.Id, locations["AGENCY2"]);
    }

    [Fact]
    public async Task SyncLocationsAsync_WhenNonJcLocationRegionMappingConfigured_AssignsRegionByLocationName()
    {
        // Arrange
        var region = new Region
        {
            JustinId = 999,
            Name = "Mapped Region",
            CreatedById = User.SystemUser,
        };

        var location = new Location
        {
            AgencyId = "SS_NON_JC",
            Name = "Seeded Non-JC Location",
            Timezone = "America/Vancouver",
            CreatedById = User.SystemUser,
        };

        _dbContext.Regions.Add(region);
        _dbContext.Locations.Add(location);
        await _dbContext.SaveChangesAsync(TestContext.Current.CancellationToken);

        var service = CreateService(
            "[]",
            new JCInterfaceOptions
            {
                NonJcInterfaceLocationRegions = new Dictionary<string, string> { [location.Name] = region.Name },
            }
        );

        // Act
        await service.SyncLocationsAsync(TestContext.Current.CancellationToken);

        // Assert
        var updatedLocation = await _dbContext.Locations.SingleAsync(
            l => l.Id == location.Id,
            TestContext.Current.CancellationToken
        );
        Assert.Equal(region.Id, updatedLocation.RegionId);
    }

    [Fact]
    public async Task SyncCourtRoomsAsync_WhenCalledTwice_UpsertsCourtRoomsLinkedToLocationWithoutDuplicating()
    {
        // Arrange
        _dbContext.Locations.Add(
            new Location
            {
                AgencyId = "AGENCY1",
                Name = "Victoria Law Courts",
                JustinLocationCode = "100",
                Timezone = "America/Vancouver",
                CreatedById = User.SystemUser,
            }
        );
        await _dbContext.SaveChangesAsync(TestContext.Current.CancellationToken);

        const string roomsJson = """
            [
                { "codeType": "Room", "code": "101", "shortDesc": "101", "longDesc": "Room 101", "flex": "100" }
            ]
            """;
        var service = CreateService(roomsJson);

        // Act
        await service.SyncCourtRoomsAsync(TestContext.Current.CancellationToken);
        await service.SyncCourtRoomsAsync(TestContext.Current.CancellationToken);

        // Assert
        var location = await _dbContext.Locations.SingleAsync(
            l => l.AgencyId == "AGENCY1",
            TestContext.Current.CancellationToken
        );
        var courtRoom = await _dbContext.CourtRooms.SingleAsync(
            cr => cr.Room == "101",
            TestContext.Current.CancellationToken
        );
        Assert.Equal(location.Id, courtRoom.LocationId);
    }

    /// <summary>
    /// Routes JC-Interface HTTP calls made by SyncLocationsAsync: the per-region
    /// location-codes lookup and the flat locations list.
    /// </summary>
    private static string JcInterfaceLocationRoutes(HttpRequestMessage request)
    {
        var path = request.RequestUri!.AbsolutePath;

        if (path.Contains("/locations/codes"))
            return "[100]";

        if (path.EndsWith("/locations"))
            return """
                [
                    { "codeType": "Location", "code": "AGENCY1", "shortDesc": "100", "longDesc": "Victoria Law Courts", "flex": "" }
                ]
                """;

        return "[]";
    }
}
